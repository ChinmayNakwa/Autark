/**
 * Sets up the Warden: a Bloxchain governed account (BasicFactory → BasicAccount on Sepolia) that holds scoped ENS
 * resolver roles for the fleet. Safe to run again: each step reads the chain first and sends only what is missing.
 *
 *   1. keys      broadcaster, agent and recovery keys, generated into apps/api/.env (never printed)
 *   2. gas       a little Sepolia ETH from the owner (ENS_ADMIN_KEY) to the broadcaster and the agent
 *   3. mint      the account, owned by the ENS admin key, 1-day time lock (BasicAccount's floor)
 *   4. guard     register setText / setAddress, whitelist the fleet's resolver for both
 *   5. roles     FLEET_AGENT role for the agent key, and the grants in src/warden/policy.ts
 *   6. ENS       the resolver grants the account setText on the routine keys and setAddress on the payee record
 *   7. check     flowReadiness on both flows
 *
 *   npm run warden:setup -w @autark/api
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import "../src/config.js"; // loads apps/api/.env
import official from "@bloxchain/contracts/official-deployed-addresses.json" with { type: "json" };
import {
  BasicFactory,
  EngineBlox,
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
  flowReadiness,
  formatFlowReadiness,
  getOfficialAddress,
  getOfficialBasicMint,
  guardConfigBatchExecutionParams,
  resolveHandlerForSelectors,
  resolveOfficialNetwork,
  roleConfigBatchExecutionParams,
} from "@bloxchain/sdk";
import { permissionedResolverAbi } from "@autark/ens";
import { type Hex, createPublicClient, createWalletClient, encodeFunctionData, formatEther, http, keccak256, parseEther, toHex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { AGENT_ROLE, AGENT_ROLE_NAME, FUNCTIONS, GRANTS, PAYEE_COIN_TYPE, SET_ADDRESS, SET_TEXT, WARDEN_TEXT_KEYS, grantBitmap } from "../src/warden/policy.js";

const ENV = new URL("../.env", import.meta.url);
const envText = () => (existsSync(ENV) ? readFileSync(ENV, "utf8") : "");
const saveEnv = (k: string, v: string) => {
  let t = envText();
  t = new RegExp(`^${k}=.*$`, "m").test(t) ? t.replace(new RegExp(`^${k}=.*$`, "m"), `${k}=${v}`) : `${t.trimEnd()}\n${k}=${v}\n`;
  writeFileSync(ENV, t);
  process.env[k] = v;
};
const need = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`${k} is not set in apps/api/.env`);
  return v;
};
const keyFor = (k: string): Hex => {
  if (!process.env[k]) {
    saveEnv(k, generatePrivateKey());
    console.log(`  ${k}: generated and saved to apps/api/.env`);
  }
  return process.env[k] as Hex;
};

const rpc = need("SEPOLIA_RPC");
const resolver = need("ENS_RESOLVER") as Hex;
const transport = http(rpc, { timeout: 60_000 });
const pub = createPublicClient({ chain: sepolia, transport });
const owner = privateKeyToAccount(need("ENS_ADMIN_KEY") as Hex);
const ownerWallet = createWalletClient({ chain: sepolia, transport, account: owner });

let spent = 0n;
async function paid(hash: Hex, what: string) {
  const r = await pub.waitForTransactionReceipt({ hash, timeout: 300_000 });
  const fee = r.gasUsed * r.effectiveGasPrice;
  spent += fee;
  console.log(`  ${what}: ${r.status} · gas ${r.gasUsed} · ${formatEther(fee)} ETH · https://sepolia.etherscan.io/tx/${hash}`);
  if (r.status !== "success") throw new Error(`${what} reverted`);
  return r;
}

(async () => {
  const start = await pub.getBalance({ address: owner.address });
  console.log(`owner ${owner.address} holds ${formatEther(start)} Sepolia ETH`);

  // 1. keys
  console.log("1. keys");
  const broadcaster = privateKeyToAccount(keyFor("WARDEN_BROADCASTER_KEY"));
  const agent = privateKeyToAccount(keyFor("WARDEN_AGENT_KEY"));
  const recovery = privateKeyToAccount(keyFor("WARDEN_RECOVERY_KEY"));
  console.log(`  broadcaster ${broadcaster.address}\n  agent       ${agent.address}\n  recovery    ${recovery.address}`);

  // 2. gas for the two keys that send transactions
  console.log("2. gas");
  for (const [who, addr, amount] of [
    ["broadcaster", broadcaster.address, "0.01"],
    ["agent", agent.address, "0.005"],
  ] as const) {
    const bal = await pub.getBalance({ address: addr });
    if (bal >= parseEther(amount) / 2n) console.log(`  ${who} holds ${formatEther(bal)} ETH: enough`);
    else await paid(await ownerWallet.sendTransaction({ to: addr, value: parseEther(amount) - bal }), `fund ${who} to ${amount} ETH`);
  }

  // 3. mint
  console.log("3. mint");
  const network = resolveOfficialNetwork(official as any, sepolia.id);
  const { factory: factoryAddress } = getOfficialBasicMint(network);
  const factory = new BasicFactory(pub as any, ownerWallet as any, factoryAddress, sepolia, basicFactorySendGasLimit(network));
  const predicted = await factory.predictClone({ deployer: owner.address, initialOwner: owner.address, index: 0n });
  const code = await pub.getCode({ address: predicted });
  if (code && code !== "0x") console.log(`  account ${predicted} already minted`);
  else {
    const params = { initialOwner: owner.address, broadcaster: broadcaster.address, recovery: recovery.address, timeLockPeriodSec: 86_400n, index: 0n };
    // The mint needs ~77M gas. Many public RPCs cap eth_call below that and report a false OperationFailed, so it is
    // simulated on an RPC that allows it (WARDEN_SIM_RPC), then sent through ours without a second simulation.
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
      throw new Error(`the mint would revert (simulated on ${new URL(simRpc).host}): ${err?.shortMessage ?? err?.message}`);
    }
    console.log(`  simulated on ${new URL(simRpc).host}: ok`);
    const res = await factory.cloneBloxDeterministic(params, { from: owner.address, simulationMode: "skip" });
    await paid(res.hash, `mint BasicAccount ${predicted}`);
  }
  if (process.env.WARDEN_ACCOUNT?.toLowerCase() !== predicted.toLowerCase()) saveEnv("WARDEN_ACCOUNT", predicted);
  const account = predicted as Hex;

  const asOwner = new GuardController(pub as any, ownerWallet as any, account, sepolia);
  const bWallet = createWalletClient({ chain: sepolia, transport, account: broadcaster });
  const asBroadcaster = new GuardController(pub as any, bWallet as any, account, sepolia);
  const signer = new MetaTransactionSigner(pub as any, ownerWallet as any, account, sepolia);
  const guardDefs = getOfficialAddress(network, "GuardControllerDefinitions");
  const rbacDefs = getOfficialAddress(network, "RuntimeRBACDefinitions");

  /**
   * A config batch: the owner signs request-and-approve, the broadcaster submits it. Sent with a fixed, generous gas
   * limit: estimation sizes the outer call to succeed, and an inner call that runs out of gas does not revert it.
   */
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
    const r = await paid(res.hash, `${kind} config batch`);
    const outcomes = asOwner.readInnerOutcomes(r, { address: account } as any);
    if (!outcomes.some((o) => o.statusName === "COMPLETED")) throw new Error(`${kind} batch mined but did not complete: ${JSON.stringify(outcomes.map((o) => o.statusName))}`);
  }

  // 4. guard: schemas and the resolver on the whitelist
  console.log("4. guard");
  const supported = new Set((await asOwner.getSupportedFunctions()).map((s) => s.toLowerCase()));
  const guardActions = [];
  for (const f of FUNCTIONS) {
    if (!supported.has(f.selector)) guardActions.push({ actionType: GuardConfigActionType.REGISTER_FUNCTION, data: encodeRegisterFunction(pub as any, guardDefs, f.signature, f.operation, [...f.actions]) });
    const listed = supported.has(f.selector) ? (await asOwner.getFunctionWhitelistTargets(f.selector)).map((a) => a.toLowerCase()) : [];
    if (!listed.includes(resolver.toLowerCase()))
      guardActions.push({ actionType: GuardConfigActionType.ADD_TARGET_TO_WHITELIST, data: encodeAddTargetToWhitelist(pub as any, guardDefs, f.selector, resolver) });
  }
  if (guardActions.length) await configBatch("guard", guardConfigBatchExecutionParams(pub as any, guardDefs, guardActions));
  else console.log("  schemas registered and resolver whitelisted already");

  // 5. roles
  console.log("5. roles");
  const roles = new Set((await asOwner.getSupportedRoles()).map((r) => r.toLowerCase()));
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
    roleActions.push({
      actionType: RoleConfigActionType.ADD_FUNCTION_TO_ROLE,
      data: encodeAddFunctionToRole(pub as any, rbacDefs, g.role, { functionSelector: g.selector, grantedActionsBitmap: grantBitmap(g), handlerForSelectors }),
    });
    console.log(`  grant ${g.roleName} ${g.selector} actions [${g.actions.join(",")}]`);
  }
  if (roleActions.length) await configBatch("role", roleConfigBatchExecutionParams(pub as any, rbacDefs, roleActions));
  else console.log("  role and grants in place already");

  // 6. ENS: the account's roles on the resolver, by record key
  console.log("6. ENS roles");
  const SET_TEXT_ROLE = 1n << 4n;
  const SET_ADDRESS_ROLE = 1n << 0n;
  const setters: { what: string; setter: Hex; resource: bigint; role: bigint }[] = [
    ...WARDEN_TEXT_KEYS.map((key) => ({
      what: `setText "${key}"`,
      setter: encodeFunctionData({ abi: permissionedResolverAbi, functionName: "setText", args: ["0x00", key, ""] }),
      resource: BigInt(keccak256(toHex(key))),
      role: SET_TEXT_ROLE,
    })),
    {
      what: `setAddress coin ${PAYEE_COIN_TYPE}`,
      setter: encodeFunctionData({ abi: permissionedResolverAbi, functionName: "setAddress", args: ["0x00", PAYEE_COIN_TYPE, "0x"] }),
      resource: BigInt(keccak256(toHex(PAYEE_COIN_TYPE, { size: 32 }))),
      role: SET_ADDRESS_ROLE,
    },
  ];
  for (const s of setters) {
    const has = await pub.readContract({ address: resolver, abi: permissionedResolverAbi, functionName: "hasRoles", args: [s.resource, s.role, account] });
    if (has) {
      console.log(`  ${s.what}: held already`);
      continue;
    }
    const { request } = await pub.simulateContract({ address: resolver, abi: permissionedResolverAbi, functionName: "grantSetterRoles", args: [s.setter, account], account: owner });
    await paid(await ownerWallet.writeContract(request), `grant ${s.what}`);
  }
  const fleetKey = BigInt(keccak256(toHex("agent-fleet")));
  const canEditFleet = await pub.readContract({ address: resolver, abi: permissionedResolverAbi, functionName: "hasRoles", args: [fleetKey, SET_TEXT_ROLE, account] });
  console.log(`  can it edit agent-fleet? ${canEditFleet ? "YES (unexpected)" : "no, as intended"}`);

  // 7. check both flows
  console.log("7. check");
  const textFlow = await flowReadiness(asOwner as any, {
    selector: SET_TEXT,
    targets: [resolver],
    roles: [
      { role: AGENT_ROLE, actions: [TxAction.SIGN_META_REQUEST_AND_APPROVE] },
      { role: EngineBlox.BROADCASTER_ROLE, actions: [TxAction.EXECUTE_META_REQUEST_AND_APPROVE] },
    ],
  } as any);
  console.log(formatFlowReadiness(textFlow));
  const payeeFlow = await flowReadiness(asOwner as any, {
    selector: SET_ADDRESS,
    targets: [resolver],
    roles: [
      { role: AGENT_ROLE, actions: [TxAction.EXECUTE_TIME_DELAY_REQUEST] },
      { role: EngineBlox.OWNER_ROLE, actions: [TxAction.SIGN_META_APPROVE, TxAction.SIGN_META_CANCEL] },
      { role: EngineBlox.BROADCASTER_ROLE, actions: [TxAction.EXECUTE_META_APPROVE, TxAction.EXECUTE_META_CANCEL] },
    ],
  } as any);
  console.log(formatFlowReadiness(payeeFlow));

  const end = await pub.getBalance({ address: owner.address });
  console.log(`\nWarden ${account}: https://sepolia.etherscan.io/address/${account}`);
  console.log(`owner spent ${formatEther(start - end)} ETH (gas ${formatEther(spent)} ETH, the rest funded the two keys); now holds ${formatEther(end)}`);
  if (!textFlow.open || !payeeFlow.open) process.exitCode = 1;
})().catch((err) => {
  console.error("warden setup failed:", err?.shortMessage ?? err?.message ?? err);
  process.exit(1);
});
