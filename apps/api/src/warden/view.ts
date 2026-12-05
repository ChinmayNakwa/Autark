import { config } from "../config.js";
import { addressOf, guardAs, pendingRequests } from "./account.js";
import { WARDEN_TEXT_KEYS } from "./policy.js";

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

let cache: { at: number; view: WardenView } | null = null;
let inflight: Promise<WardenView> | null = null;
let timeLockHours: number | null = null;

async function build(): Promise<WardenView> {
  const base: WardenView = {
    enabled: config.warden.enabled,
    account: config.warden.account || null,
    accountUrl: config.warden.account ? `https://sepolia.etherscan.io/address/${config.warden.account}` : null,
    owner: null,
    broadcaster: null,
    agent: null,
    resolver: config.ens.resolver || null,
    timeLockHours,
    textKeys: WARDEN_TEXT_KEYS,
    rules: RULES,
    pending: [],
    checkedAt: null,
    error: null,
  };
  if (!config.warden.enabled) return base;
  base.owner = addressOf("owner");
  base.broadcaster = addressOf("broadcaster");
  base.agent = addressOf("agent");
  try {
    timeLockHours ??= Number(await guardAs("owner").getTimeLockPeriodSec()) / 3600;
    base.timeLockHours = timeLockHours;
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

/** Read from the chain at most every 15 s, however often the page polls. */
export async function wardenView(fresh = false): Promise<WardenView> {
  if (!fresh && cache && Date.now() - cache.at < 15_000) return cache.view;
  inflight ??= build().finally(() => {
    inflight = null;
  });
  const view = await inflight;
  cache = { at: Date.now(), view };
  return view;
}
