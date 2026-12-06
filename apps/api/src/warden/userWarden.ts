import official from "@bloxchain/contracts/official-deployed-addresses.json" with { type: "json" };
import {
  BasicFactory,
  GUARD_CONTROLLER_FUNCTION_SELECTORS as GC,
  GUARD_CONTROLLER_OPERATION_TYPES,
  GuardConfigActionType,
  GuardController,
  MetaTransactionSigner,
  RUNTIME_RBAC_FUNCTION_SELECTORS,
  RUNTIME_RBAC_OPERATION_TYPES,
  RoleConfigActionType,
  RuntimeRBAC,
  TxAction,
  basicFactorySendGasLimit,
  encodeAddFunctionToRole,
  encodeAddTargetToWhitelist,
  encodeAddWallet,
  encodeCreateRole,
  encodeRegisterFunction,
  getOfficialAddress,
  getOfficialBasicMint,
  guardConfigBatchExecutionParams,
  resolveHandlerForSelectors,
  resolveOfficialNetwork,
  roleConfigBatchExecutionParams,
} from "@bloxchain/sdk";
import { permissionedResolverAbi } from "@autark/ens";
import { AGENT_ROLE, AGENT_ROLE_NAME, FUNCTIONS, GRANTS, PAYEE_COIN_TYPE, WARDEN_TEXT_KEYS, grantBitmap } from "@autark/governance";
import { Hono, type Context } from "hono";
import { type Hex, createPublicClient, createWalletClient, encodeFunctionData, http, isAddress, keccak256, recoverMessageAddress, toHex } from "viem";
import { randomBytes } from "node:crypto";
import { accountKey, isHederaAccount, verifyHederaSignature } from "../auth/hedera.js";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { z } from "zod";
import { currentUser } from "../auth/routes.js";
import { config } from "../config.js";
import { decryptSecret, encryptSecret, secretsConfigured } from "../crypto/secrets.js";
import { db } from "../db.js";
import { log } from "../log.js";
import { WardenError, decide, requestPayeeChange, textEdit } from "./account.js";
import { type WardenCtx, withWarden } from "./ctx.js";
import { wardenView } from "./view.js";
import { QuotaError, takeQuota } from "../platform/quota.js";

/**
 * A signed-in user's own Warden: a Bloxchain account of their own, guarding their firm's own resolver (so it can never
 * touch another firm's records). Its owner is a key made for them and held encrypted here; it signs only when the user
 * decides in their session. The platform's broadcaster and agent keys hold the other roles on it, and the platform pays
 * the gas. Same policy as Autark's: routine text edits run at once, a payee change waits for the owner.
 */

db.exec(`
CREATE TABLE IF NOT EXISTS warden_firms (
  user_address TEXT PRIMARY KEY,
  account TEXT,
  owner_key_enc TEXT NOT NULL,
  resolver TEXT,
  state TEXT NOT NULL DEFAULT 'new',
  error TEXT,
  created_at TEXT NOT NULL
);
`);

export class UserWardenError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 401 | 404 | 409 | 502 | 503 = 400,
  ) {
    super(message);
  }
}

interface Row {
  user_address: string;
  account: string | null;
  owner_key_enc: string;
  resolver: string | null;
  state: "new" | "provisioning" | "ready" | "failed";
  error: string | null;
}
const rowOf = (user: string) => db.prepare("SELECT * FROM warden_firms WHERE user_address = ?").get(user.toLowerCase()) as Row | undefined;
const firmResolver = (user: string) => (db.prepare("SELECT resolver FROM firm_ens WHERE user_address = ?").get(user.toLowerCase()) as { resolver: string | null } | undefined)?.resolver ?? null;

/** Whether this server can make per-user Wardens at all: the shared roles' keys, the platform admin key and SECRETS_KEY. */
export const userWardenAvailable = () =>
  Boolean(config.warden.broadcasterKey && config.warden.agentKey && config.ens.adminKey && config.ens.rpc && config.ens.subregistry && secretsConfigured());

export function wardenCtxFor(user: string): WardenCtx {
  const r = rowOf(user);
  if (!r || r.state !== "ready" || !r.account || !r.resolver) throw new UserWardenError("your Warden is not set up yet", 409);
  return {
    user: user.toLowerCase(),
    account: r.account as Hex,
    ownerKey: decryptSecret(r.owner_key_enc) as Hex,
    broadcasterKey: config.warden.broadcasterKey,
    agentKey: config.warden.agentKey,
    resolver: r.resolver as Hex,
    isDefault: false,
  };
}

const running = new Map<string, Promise<void>>();

/** Starts (or joins) the user's Warden setup in the background: it takes minutes and several transactions. */
export function startProvision(user: string): "started" | "running" | "ready" {
  const me = user.toLowerCase();
  if (!userWardenAvailable()) throw new UserWardenError("per-user Wardens are not set up on this server", 503);
  const resolver = firmResolver(me);
  if (!resolver) throw new UserWardenError("claim your firm's ENS name first: the Warden guards your own resolver", 409);
  if (rowOf(me)?.state === "ready") return "ready";
  if (running.has(me)) return "running";
  // A first setup mints an account and pays its gas on Sepolia: bounded per day across all users. A retry is free.
  if (!rowOf(me)) {
    try {
      takeQuota("warden", me);
    } catch (err) {
      if (err instanceof QuotaError) throw new UserWardenError(err.message, 503);
      throw err;
    }
  }
  if (!rowOf(me)) db.prepare("INSERT INTO warden_firms (user_address, owner_key_enc, resolver, state, created_at) VALUES (?, ?, ?, 'provisioning', ?)").run(me, encryptSecret(generatePrivateKey()), resolver, new Date().toISOString());
  db.prepare("UPDATE warden_firms SET state = 'provisioning', error = NULL, resolver = ? WHERE user_address = ?").run(resolver, me);
  const job = provision(me)
    .then(() => void 0)
    .catch((err: any) => {
      const msg = String(err?.shortMessage ?? err?.message ?? err).slice(0, 300);
      db.prepare("UPDATE warden_firms SET state = 'failed', error = ? WHERE user_address = ?").run(msg, me);
      log("warn", "warden: user setup failed", { error: msg });
    })
    .finally(() => running.delete(me));
  running.set(me, job);
  return "started";
}

/** Every step reads the chain first and sends only what is missing, so a retry after a failure picks up where it stopped. */
async function provision(me: string): Promise<void> {
  const r = rowOf(me)!;
  const ownerKey = decryptSecret(r.owner_key_enc) as Hex;
  const resolver = r.resolver as Hex;
  const transport = http(config.ens.rpc, { timeout: 60_000 });
  const pub = createPublicClient({ chain: sepolia, transport });
  const platform = privateKeyToAccount(config.ens.adminKey as Hex);
  const platformWallet = createWalletClient({ chain: sepolia, transport, account: platform });
  const owner = privateKeyToAccount(ownerKey);
  const ownerWallet = createWalletClient({ chain: sepolia, transport, account: owner });
  const broadcaster = privateKeyToAccount(config.warden.broadcasterKey as Hex);
  const bWallet = createWalletClient({ chain: sepolia, transport, account: broadcaster });
  const agent = privateKeyToAccount(config.warden.agentKey as Hex);
  // Recovery belongs to the user: their own sign-in wallet when it is an EVM address, never the platform by choice.
  const recovery = isAddress(me)
    ? (me as Hex)
    : process.env.WARDEN_RECOVERY_KEY
      ? privateKeyToAccount(process.env.WARDEN_RECOVERY_KEY as Hex).address
      : platform.address;
  const wait = async (hash: Hex, what: string) => {
    const rc = await pub.waitForTransactionReceipt({ hash, timeout: 300_000 });
    if (rc.status !== "success") throw new Error(`${what} reverted`);
    return rc;
  };

  // 1. mint: sent and owned by the user's owner key
  const network = resolveOfficialNetwork(official as any, sepolia.id);
  const { factory: factoryAddress } = getOfficialBasicMint(network);
  const factory = new BasicFactory(pub as any, ownerWallet as any, factoryAddress, sepolia, basicFactorySendGasLimit(network));
  const predicted = await factory.predictClone({ deployer: owner.address, initialOwner: owner.address, index: 0n });
  const code = await pub.getCode({ address: predicted });
  if (!code || code === "0x") {
    // The factory only mints for the sender itself (initialOwner == msg.sender), so the owner key sends the mint and
    // the platform first tops it up with the gas it needs.
    const gasPrice = await pub.getGasPrice();
    const need = (basicFactorySendGasLimit(network) * gasPrice * 4n);
    const have = await pub.getBalance({ address: owner.address });
    if (have < need) await wait(await platformWallet.sendTransaction({ to: owner.address, value: need - have }), "fund the owner key");
    const params = { initialOwner: owner.address, broadcaster: broadcaster.address, recovery, timeLockPeriodSec: 86_400n, index: 0n };
    const simRpc = process.env.WARDEN_SIM_RPC || "https://sepolia.gateway.tenderly.co";
    const sim = new BasicFactory(createPublicClient({ chain: sepolia, transport: http(simRpc, { timeout: 60_000 }) }) as any, ownerWallet as any, factoryAddress, sepolia, basicFactorySendGasLimit(network));
    try {
      await (sim as any).client.simulateContract({
        address: factoryAddress,
        abi: (sim as any).abi,
        functionName: "cloneBloxDeterministic",
        args: [params.initialOwner, params.broadcaster, params.recovery, params.timeLockPeriodSec, params.index, `0x${"0".repeat(64)}`],
        account: owner,
        gas: basicFactorySendGasLimit(network),
      });
    } catch (err: any) {
      throw new Error(`the mint would revert: ${err?.shortMessage ?? err?.message}`);
    }
    const res = await factory.cloneBloxDeterministic(params, { from: owner.address, simulationMode: "skip" });
    await wait(res.hash, "mint");
  }
  db.prepare("UPDATE warden_firms SET account = ? WHERE user_address = ?").run(predicted, me);
  const account = predicted as Hex;

  // 2. guard and roles: the owner signs, the broadcaster submits
  const asOwner = new GuardController(pub as any, ownerWallet as any, account, sepolia);
  const asBroadcaster = new GuardController(pub as any, bWallet as any, account, sepolia);
  const signer = new MetaTransactionSigner(pub as any, ownerWallet as any, account, sepolia);
  const guardDefs = getOfficialAddress(network, "GuardControllerDefinitions");
  const rbacDefs = getOfficialAddress(network, "RuntimeRBACDefinitions");
  const BATCH_GAS = 20_000_000n;
  async function configBatch(kind: "guard" | "role", executionParams: Hex) {
    const handler = kind === "guard" ? GC.GUARD_CONFIG_BATCH_META_SELECTOR : RUNTIME_RBAC_FUNCTION_SELECTORS.ROLE_CONFIG_BATCH_META_SELECTOR;
    const exec = kind === "guard" ? GC.GUARD_CONFIG_BATCH_EXECUTE_SELECTOR : RUNTIME_RBAC_FUNCTION_SELECTORS.ROLE_CONFIG_BATCH_EXECUTE_SELECTOR;
    const op = kind === "guard" ? GUARD_CONTROLLER_OPERATION_TYPES.CONTROLLER_CONFIG_BATCH : RUNTIME_RBAC_OPERATION_TYPES.ROLE_CONFIG_BATCH;
    const params = await asOwner.createMetaTxParams(account, handler, TxAction.SIGN_META_REQUEST_AND_APPROVE, 3600n, 0n, owner.address);
    const unsigned = await asOwner.generateUnsignedMetaTransactionForNew(owner.address, account, 0n, 0n, op, exec, executionParams, params);
    const signed = await signer.signMetaTransactionWithWallet(unsigned);
    const res =
      kind === "guard"
        ? await asBroadcaster.guardConfigBatchRequestAndApprove(signed, { from: broadcaster.address, gas: BATCH_GAS })
        : await new RuntimeRBAC(pub as any, bWallet as any, account, sepolia).roleConfigBatchRequestAndApprove(signed, { from: broadcaster.address, gas: BATCH_GAS });
    const rc = await wait(res.hash, `${kind} config`);
    if (!asOwner.readInnerOutcomes(rc, { address: account } as any).some((o) => o.statusName === "COMPLETED")) throw new Error(`${kind} config mined but did not complete`);
  }

  const supported = new Set((await asOwner.getSupportedFunctions()).map((s) => s.toLowerCase()));
  const guardActions = [];
  for (const f of FUNCTIONS) {
    if (!supported.has(f.selector)) guardActions.push({ actionType: GuardConfigActionType.REGISTER_FUNCTION, data: encodeRegisterFunction(pub as any, guardDefs, f.signature, f.operation, [...f.actions]) });
    const listed = supported.has(f.selector) ? (await asOwner.getFunctionWhitelistTargets(f.selector)).map((a) => a.toLowerCase()) : [];
    if (!listed.includes(resolver.toLowerCase())) guardActions.push({ actionType: GuardConfigActionType.ADD_TARGET_TO_WHITELIST, data: encodeAddTargetToWhitelist(pub as any, guardDefs, f.selector, resolver) });
  }
  if (guardActions.length) await configBatch("guard", guardConfigBatchExecutionParams(pub as any, guardDefs, guardActions));

  const roles = new Set((await asOwner.getSupportedRoles()).map((x) => x.toLowerCase()));
  const roleActions = [];
  if (!roles.has(AGENT_ROLE.toLowerCase())) {
    roleActions.push({ actionType: RoleConfigActionType.CREATE_ROLE, data: encodeCreateRole(pub as any, rbacDefs, AGENT_ROLE_NAME, 1n) });
    roleActions.push({ actionType: RoleConfigActionType.ADD_WALLET, data: encodeAddWallet(pub as any, rbacDefs, AGENT_ROLE, agent.address) });
  } else if (!(await asOwner.getAuthorizedWallets(AGENT_ROLE)).some((w) => w.toLowerCase() === agent.address.toLowerCase())) {
    roleActions.push({ actionType: RoleConfigActionType.ADD_WALLET, data: encodeAddWallet(pub as any, rbacDefs, AGENT_ROLE, agent.address) });
  }
  const held = new Map<string, Set<string>>();
  for (const g of GRANTS) {
    if (!held.has(g.role)) {
      const perms = roles.has(g.role.toLowerCase()) ? await asOwner.getActiveRolePermissions(g.role) : [];
      held.set(g.role, new Set(perms.map((p: any) => String(p.functionSelector).toLowerCase())));
    }
    if (held.get(g.role)!.has(g.selector.toLowerCase())) continue;
    const handlerForSelectors = g.builtin ? await resolveHandlerForSelectors(asOwner as any, g.selector) : undefined;
    roleActions.push({ actionType: RoleConfigActionType.ADD_FUNCTION_TO_ROLE, data: encodeAddFunctionToRole(pub as any, rbacDefs, g.role, { functionSelector: g.selector, grantedActionsBitmap: grantBitmap(g), handlerForSelectors }) });
  }
  if (roleActions.length) await configBatch("role", roleConfigBatchExecutionParams(pub as any, rbacDefs, roleActions));

  // 3. ENS: this account's roles on the firm's own resolver, by record key (the platform holds every role on it)
  const SET_TEXT_ROLE = 1n << 4n;
  const SET_ADDRESS_ROLE = 1n << 0n;
  const setters = [
    ...WARDEN_TEXT_KEYS.map((key) => ({
      setter: encodeFunctionData({ abi: permissionedResolverAbi, functionName: "setText", args: ["0x00", key, ""] }),
      resource: BigInt(keccak256(toHex(key))),
      role: SET_TEXT_ROLE,
    })),
    {
      setter: encodeFunctionData({ abi: permissionedResolverAbi, functionName: "setAddress", args: ["0x00", PAYEE_COIN_TYPE, "0x"] }),
      resource: BigInt(keccak256(toHex(PAYEE_COIN_TYPE, { size: 32 }))),
      role: SET_ADDRESS_ROLE,
    },
  ];
  for (const s of setters) {
    const has = await pub.readContract({ address: resolver, abi: permissionedResolverAbi, functionName: "hasRoles", args: [s.resource, s.role, account] });
    if (has) continue;
    const { request } = await pub.simulateContract({ address: resolver, abi: permissionedResolverAbi, functionName: "grantSetterRoles", args: [s.setter, account], account: platform });
    await wait(await platformWallet.writeContract(request), "grant ENS role");
  }
  db.prepare("UPDATE warden_firms SET state = 'ready', error = NULL WHERE user_address = ?").run(me);
}

// ---- routes: /registry/mine/warden ------------------------------------------------------------------------------------

export const userWardenRoutes = new Hono();

async function mine(c: Context, run: (me: string) => Promise<unknown> | unknown) {
  const me = currentUser(c);
  if (!me) return c.json({ error: "sign in with your wallet first" }, 401);
  try {
    return c.json((await run(me)) as object);
  } catch (err: any) {
    if (err instanceof UserWardenError) return c.json({ error: err.message }, err.status as 400);
    if (err instanceof WardenError) return c.json({ error: err.message, ...(err.revert ? { revert: err.revert } : {}) }, 502);
    throw err;
  }
}

const inCtx = <T>(me: string, fn: () => Promise<T>) => withWarden(wardenCtxFor(me), fn);

userWardenRoutes.get("/", (c) =>
  mine(c, async (me) => {
    const r = rowOf(me);
    const base = { available: userWardenAvailable(), state: running.has(me.toLowerCase()) ? "provisioning" : (r?.state ?? "none"), error: r?.error ?? null, needsName: !firmResolver(me) };
    if (r?.state !== "ready") return { ...base, view: null };
    return { ...base, view: await inCtx(me, () => wardenView(c.req.query("fresh") === "1")) };
  }),
);

userWardenRoutes.post("/", (c) => mine(c, (me) => ({ result: startProvision(me) })));

/** A routine record edit, made at once through the account. Only the keys the Warden holds a role on are accepted. */
userWardenRoutes.post("/edit", (c) =>
  mine(c, async (me) => {
    const b = z.object({ key: z.enum(WARDEN_TEXT_KEYS), value: z.string().max(300) }).safeParse(await c.req.json().catch(() => null));
    if (!b.success) throw new UserWardenError(`give key (${WARDEN_TEXT_KEYS.join(" or ")}) and a value up to 300 characters`);
    const name = (db.prepare("SELECT name FROM firm_ens WHERE user_address = ?").get(me.toLowerCase()) as { name: string } | undefined)?.name;
    if (!name) throw new UserWardenError("claim your firm's ENS name first", 409);
    return inCtx(me, () => textEdit(name, b.data.key, b.data.value));
  }),
);

/** The agent asks to change the firm's payee address; it is held until the owner approves. */
userWardenRoutes.post("/payee", (c) =>
  mine(c, async (me) => {
    const b = z.object({ address: z.string() }).safeParse(await c.req.json().catch(() => null));
    if (!b.success || !isAddress(b.data.address)) throw new UserWardenError("give a payee address (0x…)");
    const name = (db.prepare("SELECT name FROM firm_ens WHERE user_address = ?").get(me.toLowerCase()) as { name: string } | undefined)?.name;
    if (!name) throw new UserWardenError("claim your firm's ENS name first", 409);
    return inCtx(me, () => requestPayeeChange(name, b.data.address as Hex, PAYEE_COIN_TYPE));
  }),
);

/**
 * Approving a held request needs the user's own wallet to sign this exact request, not only their session: the owner key
 * is held by the server, so a session alone (stolen cookie, the server itself) must not be able to both ask for a payee
 * change and approve it. Cancelling is the safe direction and needs only the session.
 */
const APPROVAL_TTL_MS = 5 * 60_000;
const approvals = new Map<string, { message: string; expires: number }>();
const approvalKey = (me: string, id: bigint) => `${me.toLowerCase()}#${id}`;

export function approvalMessage(me: string, account: string, id: bigint, nonce: string, issuedAt: string) {
  return `Autark: I approve Warden request #${id} on account ${account} for ${me.toLowerCase()}.\nNonce: ${nonce}\nIssued at: ${issuedAt}`;
}

/** Checks a signature by the user's sign-in wallet over the approval message the server issued for this request. */
export async function checkApproval(me: string, id: bigint, body: { signature?: unknown; signatureMap?: unknown }, now = Date.now()): Promise<void> {
  const key = approvalKey(me, id);
  const issued = approvals.get(key);
  if (!issued || issued.expires < now) throw new UserWardenError("ask for an approval message first (it lasts 5 minutes)", 409);
  let ok = false;
  if (isHederaAccount(me)) {
    if (typeof body.signatureMap !== "string") throw new UserWardenError("signatureMap (base64) is required for a Hedera account");
    const k = await accountKey(me).catch(() => null);
    ok = Boolean(k && verifyHederaSignature(issued.message, body.signatureMap, k));
  } else {
    if (typeof body.signature !== "string") throw new UserWardenError("signature is required: sign the approval message with your wallet");
    try {
      const signer = await recoverMessageAddress({ message: issued.message, signature: body.signature as Hex });
      ok = signer.toLowerCase() === me.toLowerCase();
    } catch {
      ok = false;
    }
  }
  if (!ok) throw new UserWardenError("the signature is not your wallet's signature on this approval", 401);
  approvals.delete(key); // one signature, one approval
}

/** Issues the message the user's wallet must sign to approve request `id` (it replaces any earlier one for it). */
export function issueApproval(me: string, account: string, id: bigint, now = Date.now()): string {
  const message = approvalMessage(me, account, id, randomBytes(12).toString("hex"), new Date(now).toISOString());
  if (approvals.size > 10_000) for (const [k, v] of approvals) if (v.expires < now) approvals.delete(k);
  approvals.set(approvalKey(me, id), { message, expires: now + APPROVAL_TTL_MS });
  return message;
}

userWardenRoutes.get("/requests/:id/approval", (c) =>
  mine(c, (me) => {
    const id = BigInt(Number(c.req.param("id")) || 0);
    return { message: issueApproval(me, wardenCtxFor(me).account, id) };
  }),
);

userWardenRoutes.post("/requests/:id/approve", (c) =>
  mine(c, async (me) => {
    const id = BigInt(Number(c.req.param("id")) || 0);
    await checkApproval(me, id, ((await c.req.json().catch(() => ({}))) ?? {}) as { signature?: unknown; signatureMap?: unknown });
    return inCtx(me, async () => {
      const out = await decide(id, "approve", me.slice(0, 12));
      await wardenView(true);
      return out;
    });
  }),
);

userWardenRoutes.post("/requests/:id/cancel", (c) =>
  mine(c, async (me) => {
    const id = BigInt(Number(c.req.param("id")) || 0);
    return inCtx(me, async () => {
      const out = await decide(id, "cancel", me.slice(0, 12));
      await wardenView(true);
      return out;
    });
  }),
);
