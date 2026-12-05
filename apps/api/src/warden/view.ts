import { config } from "../config.js";
import { currentWarden, withWarden, type WardenCtx } from "./ctx.js";
import { addressOf, guardAs, pendingRequests } from "./account.js";
import { WARDEN_TEXT_KEYS } from "@autark/governance";

/** What the Governance page shows about the Warden: the account, its rules, and the requests held on it. */
export interface WardenView {
  enabled: boolean;
  account: string | null;
  accountUrl: string | null;
  owner: string | null;
  broadcaster: string | null;
  agent: string | null;
  resolver: string | null;
  timeLockHours: number | null;
  textKeys: readonly string[];
  rules: { action: string; outcome: "allowed" | "held" | "rejected"; enforcedBy: string }[];
  pending: {
    txId: string;
    operation: string;
    name: string | null;
    key: string | null;
    value: string | null;
    requester: string;
    releaseTime: string | null;
    requestedUrl: string | null;
  }[];
  checkedAt: string | null;
  error: string | null;
}

const RULES: WardenView["rules"] = [
  { action: `Agent edits a routine record (${WARDEN_TEXT_KEYS.join(", ")})`, outcome: "allowed", enforcedBy: "Bloxchain lets it run at once; ENS role on that key" },
  { action: "Agent changes a payee address", outcome: "held", enforcedBy: "Bloxchain: request only; the owner approves or cancels" },
  { action: "Agent changes a payee without review", outcome: "rejected", enforcedBy: "Bloxchain: no role holds that action (NoPermission)" },
  { action: "Agent rewrites the fleet list (agent-fleet)", outcome: "rejected", enforcedBy: "ENS: the account holds no role on that key" },
  { action: "Any other contract or function", outcome: "rejected", enforcedBy: "Bloxchain: target not whitelisted" },
];

const cache = new Map<string, { at: number; view: WardenView }>();
const inflight = new Map<string, Promise<WardenView>>();
const timeLocks = new Map<string, number>();
const walletsReady = (w: WardenCtx) => Boolean(w.account && w.broadcasterKey && w.agentKey && w.ownerKey && config.ens.rpc && w.resolver);

async function build(): Promise<WardenView> {
  const w = currentWarden();
  const base: WardenView = {
    enabled: walletsReady(w),
    account: w.account || null,
    accountUrl: w.account ? `https://sepolia.etherscan.io/address/${w.account}` : null,
    owner: null,
    broadcaster: null,
    agent: null,
    resolver: w.resolver || null,
    timeLockHours: timeLocks.get(w.account) ?? null,
    textKeys: WARDEN_TEXT_KEYS,
    rules: RULES,
    pending: [],
    checkedAt: null,
    error: null,
  };
  if (!base.enabled) return base;
  base.owner = addressOf("owner");
  base.broadcaster = addressOf("broadcaster");
  base.agent = addressOf("agent");
  try {
    if (!timeLocks.has(w.account)) timeLocks.set(w.account, Number(await guardAs("owner").getTimeLockPeriodSec()) / 3600);
    base.timeLockHours = timeLocks.get(w.account) ?? null;
    base.pending = (await pendingRequests()).map((r) => ({
      txId: r.txId,
      operation: r.operation,
      name: r.name,
      key: r.key,
      value: r.value,
      requester: r.requester,
      releaseTime: r.releaseTime,
      requestedUrl: r.requestedHash ? `https://sepolia.etherscan.io/tx/${r.requestedHash}` : null,
    }));
    base.checkedAt = new Date().toISOString();
  } catch (err: any) {
    base.error = String(err?.shortMessage ?? err?.message ?? err).slice(0, 200);
  }
  return base;
}

/** Read from the chain at most every 15 s per account, however often the page polls. */
export async function wardenView(fresh = false): Promise<WardenView> {
  const w = currentWarden();
  const key = w.account || "";
  const hit = cache.get(key);
  if (!fresh && hit && Date.now() - hit.at < 15_000) return hit.view;
  let p = inflight.get(key);
  if (!p) {
    p = withWarden(w, build).finally(() => inflight.delete(key));
    inflight.set(key, p);
  }
  const view = await p;
  cache.set(key, { at: Date.now(), view });
  return view;
}
