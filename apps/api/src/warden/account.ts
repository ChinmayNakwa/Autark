import {
  GUARD_CONTROLLER_FUNCTION_SELECTORS as GC,
  GuardController,
  MetaTransactionSigner,
  TxAction,
  type InnerTxOutcome,
  type MetaTransaction,
  type TransactionResult,
  explainError,
  readInnerOutcomes,
  txIdFromReceipt,
} from "@bloxchain/sdk";
import { dnsEncode, permissionedResolverAbi } from "@autark/ens";
import {
  type Hex,
  type PublicClient,
  type TransactionReceipt,
  type WalletClient,
  createPublicClient,
  createWalletClient,
  decodeAbiParameters,
  decodeErrorResult,
  encodeFunctionData,
  http,
  parseAbi,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { config } from "../config.js";
import { db } from "../db.js";
import { logAction } from "../fleet/governance.js";
import { OP_PAYEE, OP_TEXT, SET_ADDRESS, SET_TEXT, STATUS_NAMES, type WardenRecord, opType } from "./policy.js";

/**
 * The Warden's chain side: the agent's routine edits, its payee-change requests, and the owner's decisions on them,
 * each sent through the Bloxchain account and logged with its Sepolia transaction.
 */

db.exec(`
  CREATE TABLE IF NOT EXISTS warden_txs (
    tx_id INTEGER PRIMARY KEY,
    kind TEXT NOT NULL,
    name TEXT,
    key TEXT,
    value TEXT,
    requested_hash TEXT,
    requested_at TEXT NOT NULL,
    decided_hash TEXT,
    decided_at TEXT,
    decided_by TEXT
  );
`);

export class WardenError extends Error {
  constructor(
    message: string,
    readonly hash: Hex | null = null,
    readonly revert: string | null = null,
  ) {
    super(message);
  }
}

export type Signer = "owner" | "broadcaster" | "agent";

const etherscan = (hash: string) => `https://sepolia.etherscan.io/tx/${hash}`;
const TEXT_GAS = 250_000n;
const PAYEE_GAS = 250_000n;
/**
 * Outer gas for every send through the account. Gas estimation sizes the outer call just large enough to succeed,
 * and an inner call that runs out of gas is recorded as FAILED without reverting it, so estimates are not used.
 */
const OUTER_GAS = 8_000_000n;
const META_TTL = 3600n;

let pubClient: PublicClient | null = null;
export function publicClient(): PublicClient {
  pubClient ??= createPublicClient({ chain: sepolia, transport: http(config.ens.rpc, { timeout: 30_000 }) }) as PublicClient;
  return pubClient;
}

const keyOf = (who: Signer): Hex => {
  const k = who === "owner" ? config.ens.adminKey : who === "broadcaster" ? config.warden.broadcasterKey : config.warden.agentKey;
  if (!k) throw new WardenError(`the warden's ${who} key is not set`);
  return k as Hex;
};

export const addressOf = (who: Signer) => privateKeyToAccount(keyOf(who)).address;

export function walletOf(who: Signer): WalletClient {
  return createWalletClient({ chain: sepolia, transport: http(config.ens.rpc, { timeout: 30_000 }), account: privateKeyToAccount(keyOf(who)) });
}

export function accountAddress(): Hex {
  if (!config.warden.account) throw new WardenError("WARDEN_ACCOUNT is not set; run npm run warden:setup");
  return config.warden.account as Hex;
}

/** The account's GuardController, sending (and reading) as one of its keys. */
export const guardAs = (who: Signer) => new GuardController(publicClient(), walletOf(who), accountAddress(), sepolia);

const resolver = () => config.ens.resolver as Hex;

/** A call's arguments without its selector, as Bloxchain stores them. */
const argsOf = (calldata: Hex): Hex => `0x${calldata.slice(10)}`;

async function signAs(who: Signer, unsigned: MetaTransaction): Promise<MetaTransaction> {
  return new MetaTransactionSigner(publicClient(), walletOf(who), accountAddress(), sepolia).signMetaTransactionWithWallet(unsigned);
}

/** Waits for a send and reads the account's own verdict on it: a mined transaction is not a completed one. */
async function settle(
  res: TransactionResult,
): Promise<{ hash: Hex; receipt: TransactionReceipt; txId: bigint | null; status: string | null; innerRevert: string | null }> {
  const receipt = await res.wait();
  if (receipt.status !== "success") throw new WardenError("reverted on-chain", res.hash);
  const outcome: InnerTxOutcome | undefined = readInnerOutcomes(receipt, { address: accountAddress() })[0];
  const txId = outcome?.txId ?? txIdFromReceipt(receipt, { address: accountAddress() }) ?? null;
  const innerRevert = outcome?.statusName === "FAILED" ? innerRevertName(outcome.result) : null;
  return { hash: res.hash, receipt, txId, status: outcome?.statusName ?? null, innerRevert };
}

/** The target's revert inside a FAILED record, e.g. the resolver's EACUnauthorizedAccountRoles. */
const resolverErrors = parseAbi(["error EACUnauthorizedAccountRoles(uint256 resource, uint256 roleBitmap, address account)"]);
export function innerRevertName(data: Hex | undefined): string {
  if (!data || data === "0x") return "no revert data (out of gas?)";
  try {
    const e = decodeErrorResult({ abi: resolverErrors, data });
    return `${e.errorName}(${(e.args ?? []).map(String).join(", ")})`;
  } catch {
    return data.slice(0, 10);
  }
}

/** The revert's name and arguments, e.g. "TargetNotWhitelisted(0x…, 0x…)". */
export function revertName(err: unknown): string {
  try {
    const e = explainError(err as any) as any;
    if (e?.revert?.name) return `${e.revert.name}${e.revert.args?.length ? `(${e.revert.args.map(String).join(", ")})` : ""}`;
    return String(e?.summary ?? e?.message ?? (err as any)?.shortMessage ?? (err as any)?.message ?? err).slice(0, 200);
  } catch {
    return String((err as any)?.shortMessage ?? (err as any)?.message ?? err).slice(0, 200);
  }
}

// ---- the agent's side ----------------------------------------------------------------------------------------------

/**
 * A routine record edit: the agent signs a request-and-approve, the broadcaster submits it, and it runs at once.
 * The resolver still checks the account's role on the key, so a key the Warden holds no role on fails inside.
 */
export async function textEdit(
  name: string,
  key: string,
  value: string,
): Promise<{ hash: Hex; txId: string | null; status: string | null; innerRevert: string | null }> {
  const agent = addressOf("agent");
  const g = guardAs("agent");
  const params = await g.createMetaTxParams(accountAddress(), GC.REQUEST_AND_APPROVE_EXECUTION_SELECTOR, TxAction.SIGN_META_REQUEST_AND_APPROVE, META_TTL, 0n, agent);
  const calldata = encodeFunctionData({ abi: permissionedResolverAbi, functionName: "setText", args: [dnsEncode(name), key, value] });
  const unsigned = await g.generateUnsignedMetaTransactionForNew(agent, resolver(), 0n, TEXT_GAS, opType(OP_TEXT), SET_TEXT, argsOf(calldata), params);
  const signed = await signAs("agent", unsigned);
  const out = await settle(await guardAs("broadcaster").requestAndApproveExecution(signed, { from: addressOf("broadcaster"), gas: OUTER_GAS }));
  if (out.txId !== null) remember(out.txId, "text", name, key, value, out.hash);
  const ok = out.status === "COMPLETED";
  const byEns = out.innerRevert?.startsWith("EACUnauthorizedAccountRoles") ?? false;
  logAction({
    proposalId: null,
    name,
    action: `warden: ${key} edit${ok ? "" : byEns ? " refused by the ENS resolver" : " failed"}`,
    verdict: ok ? "allowed" : "rejected",
    reason: ok
      ? `Bloxchain record #${out.txId} completed: routine edit, no review needed`
      : byEns
        ? `Bloxchain record #${out.txId} failed inside: ENS refused, the account holds no role on "${key}" (${out.innerRevert?.split("(")[0]})`
        : `Bloxchain record #${out.txId} ${out.status?.toLowerCase() ?? "unknown"}: ${out.innerRevert ?? "no outcome"}`,
    chain: "sepolia",
    tx: out.hash,
    url: etherscan(out.hash),
  });
  return { hash: out.hash, txId: out.txId?.toString() ?? null, status: out.status, innerRevert: out.innerRevert };
}

/** A payee change: the agent may only request it. It is held on the account until the owner approves or cancels. */
export async function requestPayeeChange(name: string, payeeEvm: Hex, coinType: bigint): Promise<{ hash: Hex; txId: string }> {
  const calldata = encodeFunctionData({ abi: permissionedResolverAbi, functionName: "setAddress", args: [dnsEncode(name), coinType, payeeEvm] });
  const out = await settle(
    await guardAs("agent").executeWithTimeLock(resolver(), 0n, SET_ADDRESS, argsOf(calldata), PAYEE_GAS, opType(OP_PAYEE), { from: addressOf("agent"), gas: OUTER_GAS }),
  );
  if (out.txId === null) throw new WardenError("the request mined but its record id was not found", out.hash);
  remember(out.txId, "payee", name, coinType.toString(), payeeEvm, out.hash);
  logAction({
    proposalId: null,
    name,
    action: `warden: payee change to ${payeeEvm} requested`,
    verdict: "held",
    reason: `Bloxchain record #${out.txId} pending: a payee change waits for the owner`,
    chain: "sepolia",
    tx: out.hash,
    url: etherscan(out.hash),
  });
  return { hash: out.hash, txId: out.txId.toString() };
}

/**
 * A call the policy does not allow, sent anyway so the refusal is on-chain. Simulated first to read the revert,
 * then sent without simulation and with a fixed gas limit, so it mines as a failed transaction.
 */
export async function attemptRefused(
  what: string,
  name: string,
  send: (opts: { from: Hex; gas: bigint; simulationMode: "strict" | "skip" }) => Promise<TransactionResult>,
  from: Hex,
): Promise<{ hash: Hex | null; revert: string }> {
  let revert = "refused";
  try {
    await send({ from, gas: OUTER_GAS, simulationMode: "strict" });
    throw new WardenError(`${what} was not refused`);
  } catch (err) {
    if (err instanceof WardenError) throw err;
    revert = revertName(err);
  }
  const res = await send({ from, gas: OUTER_GAS, simulationMode: "skip" });
  const receipt = await publicClient().waitForTransactionReceipt({ hash: res.hash, timeout: 180_000 });
  if (receipt.status === "success") throw new WardenError(`${what} mined successfully`, res.hash);
  logAction({ proposalId: null, name, action: `warden: ${what}`, verdict: "rejected", reason: `refused on-chain by Bloxchain: ${revert}`, chain: "sepolia", tx: res.hash, url: etherscan(res.hash) });
  return { hash: res.hash, revert };
}

// ---- the owner's side ----------------------------------------------------------------------------------------------

/** The owner signs an approval or cancel of a held request; the broadcaster submits it. Approving skips the delay. */
export async function decide(txId: bigint, decision: "approve" | "cancel", by: string): Promise<{ hash: Hex; status: string | null }> {
  const record = await readRecord(txId);
  if (record.status !== "pending") throw new WardenError(`record #${txId} is ${record.status}, not pending`);
  const owner = addressOf("owner");
  const g = guardAs("owner");
  const handler = decision === "approve" ? GC.APPROVE_TIMELOCK_EXECUTION_META_SELECTOR : GC.CANCEL_TIMELOCK_EXECUTION_META_SELECTOR;
  const action = decision === "approve" ? TxAction.SIGN_META_APPROVE : TxAction.SIGN_META_CANCEL;
  const params = await g.createMetaTxParams(accountAddress(), handler, action, META_TTL, 0n, owner);
  const signed = await signAs("owner", await g.generateUnsignedMetaTransactionForExisting(txId, params));
  const b = guardAs("broadcaster");
  const opts = { from: addressOf("broadcaster"), gas: OUTER_GAS };
  const out = await settle(decision === "approve" ? await b.approveTimeLockExecutionWithMetaTx(signed, opts) : await b.cancelTimeLockExecutionWithMetaTx(signed, opts));
  db.prepare("UPDATE warden_txs SET decided_hash = ?, decided_at = ?, decided_by = ? WHERE tx_id = ?").run(out.hash, new Date().toISOString(), by, Number(txId));
  const ok = decision === "approve" && out.status === "COMPLETED";
  logAction({
    proposalId: null,
    name: record.name ?? "fleet",
    action: decision === "approve" ? `warden: payee change approved by ${by}` : `warden: payee change cancelled by ${by}`,
    verdict: ok ? "allowed" : "rejected",
    reason: `Bloxchain record #${txId} ${out.status?.toLowerCase() ?? "decided"}`,
    chain: "sepolia",
    tx: out.hash,
    url: etherscan(out.hash),
  });
  return { hash: out.hash, status: out.status };
}

// ---- reading back --------------------------------------------------------------------------------------------------

function remember(txId: bigint, kind: string, name: string, key: string, value: string, hash: Hex) {
  db.prepare("INSERT OR REPLACE INTO warden_txs (tx_id, kind, name, key, value, requested_hash, requested_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(
    Number(txId),
    kind,
    name,
    key,
    value,
    hash,
    new Date().toISOString(),
  );
}

/** Reads one record from the account (as the owner: the views are role-gated) and decodes its resolver call. */
export async function readRecord(txId: bigint): Promise<WardenRecord> {
  const r = await guardAs("owner").getTransaction(txId);
  const sel = r.params.executionSelector.toLowerCase();
  let name: string | null = null;
  let key: string | null = null;
  let value: string | null = null;
  try {
    if (sel === SET_TEXT) {
      const [dns, k, v] = decodeAbiParameters([{ type: "bytes" }, { type: "string" }, { type: "string" }], r.params.executionParams);
      [name, key, value] = [dnsDecode(dns), k, v];
    } else if (sel === SET_ADDRESS) {
      const [dns, coin, addr] = decodeAbiParameters([{ type: "bytes" }, { type: "uint256" }, { type: "bytes" }], r.params.executionParams);
      [name, key, value] = [dnsDecode(dns), `addr(${coin})`, addr];
    }
  } catch {
    // not a resolver call the Warden makes; shown without its arguments
  }
  return {
    txId: txId.toString(),
    status: STATUS_NAMES[Number(r.status)] ?? "unknown",
    operation: sel === SET_TEXT ? "text edit" : sel === SET_ADDRESS ? "payee change" : "other",
    requester: r.params.requester,
    target: r.params.target,
    name,
    key,
    value,
    releaseTime: r.releaseTime > 0n ? new Date(Number(r.releaseTime) * 1000).toISOString() : null,
  };
}

/** DNS wire format back to a dotted name. */
export function dnsDecode(dns: Hex): string {
  const bytes = Buffer.from(dns.slice(2), "hex");
  const labels: string[] = [];
  for (let i = 0; i < bytes.length && bytes[i] !== 0; i += bytes[i] + 1) labels.push(bytes.subarray(i + 1, i + 1 + bytes[i]).toString("utf8"));
  return labels.join(".");
}

export interface WardenTxRow {
  txId: string;
  kind: string;
  name: string | null;
  requestedHash: string | null;
  requestedAt: string;
  decidedHash: string | null;
  decidedAt: string | null;
  decidedBy: string | null;
}

export const knownTxs = (limit = 50): WardenTxRow[] =>
  (
    db.prepare("SELECT * FROM warden_txs ORDER BY tx_id DESC LIMIT ?").all(limit) as {
      tx_id: number;
      kind: string;
      name: string | null;
      requested_hash: string | null;
      requested_at: string;
      decided_hash: string | null;
      decided_at: string | null;
      decided_by: string | null;
    }[]
  ).map((r) => ({
    txId: String(r.tx_id),
    kind: r.kind,
    name: r.name,
    requestedHash: r.requested_hash,
    requestedAt: r.requested_at,
    decidedHash: r.decided_hash,
    decidedAt: r.decided_at,
    decidedBy: r.decided_by,
  }));

/** The held requests: every pending record on the account, read from the chain, not from our copy. */
export async function pendingRequests(): Promise<(WardenRecord & { requestedHash: string | null })[]> {
  const ids = await guardAs("owner").getPendingTransactions();
  const known = new Map(knownTxs(500).map((t) => [t.txId, t]));
  // A decision is final; a load-balanced RPC can still answer from a node a block behind it, so ours wins.
  const open = ids.filter((id) => !known.get(id.toString())?.decidedHash);
  const records = await Promise.all(open.map(async (id) => ({ ...(await readRecord(id)), requestedHash: known.get(id.toString())?.requestedHash ?? null })));
  return records.filter((r) => r.status === "pending");
}
