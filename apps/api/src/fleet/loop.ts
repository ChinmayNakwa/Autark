import { privateKeyToAccount } from "viem/accounts";
import { usdcBalance } from "../agents/wallet.js";
import { canonical } from "../buyer/catalogue.js";
import { EXPLORER_TX, config } from "../config.js";
import { db } from "../db.js";
import { isDeskName, publishStatus } from "../desk/hcs.js";
import { getDeskState } from "../desk/solvency.js";
import { parsePrivateKey, transferFrom } from "../hedera/operator.js";
import { log } from "../log.js";
import { ensRows, fleetSnapshot, readAgentNow, readFleetLabels, syncEnsFleet } from "../registry/ens.js";
import { getService, searchServices, type Service, type ServiceWithReputation } from "../registry/store.js";
import { startNameEpoch } from "../registry/watcher.js";
import { BRIEF_ID } from "../sellers/brief.js";
import { sellerDefs } from "../sellers/index.js";
import { workerTick } from "../workers.js";
import { createFleetAccount, type CreateDeps, fleetKey, getFleetAccount, listFleetAccounts, payeeSigner } from "./accounts.js";
import { childName, registerChildListing } from "./childDesk.js";
import { etherscanTx, fleetListCall, listingRecordCalls, writeFleet } from "./ensWrite.js";
import {
  type Proposal,
  type RepointPlan,
  Rejection,
  type RetirePlan,
  type SpawnPlan,
  expireProposals,
  failInterruptedProposals,
  lastProposal,
  logAction,
  openProposals,
  propose,
  setExecutor,
} from "./governance.js";
import { type SellerStatusRun, publishSellerStatuses } from "./sellerStatus.js";
import { amount } from "./format.js";

/**
 * The fleet's evolutionary loop, run every GOVERNANCE_INTERVAL_SEC:
 *   prune  a name insolvent for PRUNE_AFTER_MIN is proposed for repointing to the best verified listing that does the
 *          same job (same category and schemas, not a demo bad actor, not already in the fleet, and whose payee key this
 *          server holds so it can consent to the name). With none, dropping the name from the fleet is proposed instead.
 *   spawn  a desk with SPAWN_AFTER_JOBS paid jobs since the last spawn proposal, and enough float to seed a child and
 *          keep SPAWN_RESERVE, is proposed a child desk-N with its own funded account.
 * Nothing changes until a person approves; approving re-checks everything against the chain first.
 */

// ---- planning (pure) -----------------------------------------------------------------------------------------------

const jobKey = (s: Pick<Service, "category" | "inputSchema" | "outputSchema">) => canonical([s.category, s.inputSchema, s.outputSchema]);

export interface PruneMember {
  name: string;
  status: string | null;
  serviceId: string | null;
}

export interface PruneInput {
  members: PruneMember[];
  /** When the name's status became insolvent (ms), or null if not known. */
  insolventSince: (name: string) => number | null;
  /** Listings in rank order (searchServices). */
  listings: ServiceWithReputation[];
  /** Listing ids some fleet name stands for now. */
  fleetServiceIds: Set<string>;
  /** Demo bad actors: never a replacement. */
  adversarial: Set<string>;
  /** Whether this server holds the key of the listing's payee (it signs the payee's consent to the name). */
  canSign: (serviceId: string) => boolean;
  /** Names with a proposal already open. */
  open: Set<string>;
  nowMs: number;
  pruneAfterMs: number;
  parent: string;
}

export interface Watching {
  name: string;
  since: string | null;
  /** When a proposal is due (ISO), or null when it is already filed or the time is not known. */
  dueAt: string | null;
  replacement: string | null;
  note: string;
}

type NewProposal = Parameters<typeof propose>[0];

/** The best listing that can take over a name's job, or null. */
export function replacementFor(serviceId: string, input: Pick<PruneInput, "listings" | "fleetServiceIds" | "adversarial" | "canSign">): ServiceWithReputation | null {
  const current = input.listings.find((s) => s.id === serviceId) ?? getService(serviceId);
  if (!current) return null;
  const key = jobKey(current);
  return (
    input.listings.find(
      (s) =>
        s.id !== serviceId &&
        s.verification === "verified" &&
        jobKey(s) === key &&
        !input.adversarial.has(s.id) &&
        !input.fleetServiceIds.has(s.id) &&
        input.canSign(s.id),
    ) ?? null
  );
}

export function planPrune(input: PruneInput): { proposals: NewProposal[]; watching: Watching[] } {
  const proposals: NewProposal[] = [];
  const watching: Watching[] = [];
  for (const m of input.members) {
    if (m.status !== "insolvent") continue;
    const since = input.insolventSince(m.name);
    const replacement = m.serviceId ? replacementFor(m.serviceId, input) : null;
    const base = { name: m.name, since: since === null ? null : new Date(since).toISOString(), replacement: replacement?.id ?? null };
    if (input.open.has(m.name)) {
      watching.push({ ...base, dueAt: null, note: "a proposal is waiting for review" });
      continue;
    }
    if (since === null) {
      watching.push({ ...base, dueAt: null, note: "insolvent; waiting a full period from now" });
      continue;
    }
    const due = since + input.pruneAfterMs;
    if (input.nowMs < due) {
      watching.push({ ...base, dueAt: new Date(due).toISOString(), note: "insolvent; proposed once a full period has passed" });
      continue;
    }
    const minutes = Math.round((input.nowMs - since) / 60_000);
    const label = m.name.endsWith(`.${input.parent}`) ? m.name.slice(0, -input.parent.length - 1) : m.name;
    if (replacement) {
      proposals.push({
        kind: "repoint",
        name: m.name,
        summary: `Repoint ${m.name} from ${m.serviceId ?? "?"} to ${replacement.id}`,
        reason: `${m.name} has been insolvent for ${minutes} min. ${replacement.id} does the same job (same schemas, verified 402) and is paid into ${replacement.payTo}.`,
        plan: { from: m.serviceId, to: replacement.id, toPayTo: replacement.payTo, toPrice: replacement.price } satisfies RepointPlan,
      });
    } else {
      proposals.push({
        kind: "retire",
        name: m.name,
        summary: `Drop ${m.name} from the fleet`,
        reason: `${m.name} has been insolvent for ${minutes} min and no verified listing that does the same job can take its name.`,
        plan: { label, from: m.serviceId } satisfies RetirePlan,
      });
    }
  }
  return { proposals, watching };
}

export interface SpawnInput {
  desk: { name: string; status: string | null } | null;
  deskBalance: bigint | null;
  jobsSince: number;
  children: number;
  labelsInUse: Set<string>;
  open: Set<string>;
  parent: string;
  settings: { spawnAfterJobs: number; spawnSeed: bigint; spawnReserve: bigint; spawnMax: number };
}

export interface SpawnProgress {
  jobs: number;
  needJobs: number;
  children: number;
  maxChildren: number;
  deskBalance: string | null;
  needBalance: string;
  /** The same two amounts for people, e.g. "13.29 HBAR". */
  deskBalanceDisplay: string | null;
  needBalanceDisplay: string;
  nextLabel: string;
  note: string;
}

export const nextChildLabel = (inUse: Set<string>) => {
  for (let k = 2; ; k++) if (!inUse.has(`desk-${k}`)) return `desk-${k}`;
};

export function planSpawn(input: SpawnInput): { proposal: NewProposal | null; progress: SpawnProgress } {
  const s = input.settings;
  const label = nextChildLabel(input.labelsInUse);
  const name = `${label}.${input.parent}`;
  const need = s.spawnSeed + s.spawnReserve;
  const progress: SpawnProgress = {
    jobs: input.jobsSince,
    needJobs: s.spawnAfterJobs,
    children: input.children,
    maxChildren: s.spawnMax,
    deskBalance: input.deskBalance?.toString() ?? null,
    needBalance: need.toString(),
    deskBalanceDisplay: input.deskBalance === null ? null : amount(input.deskBalance),
    needBalanceDisplay: amount(need),
    nextLabel: label,
    note: "",
  };
  const no = (note: string) => ({ proposal: null, progress: { ...progress, note } });
  if (!input.desk) return no("the desk is not in the fleet");
  if (input.desk.status !== "active") return no(`the desk is ${input.desk.status ?? "without a status"}`);
  if (input.children >= s.spawnMax) return no(`the fleet already has ${input.children} spawned desk(s), the most allowed`);
  if (input.open.has(name)) return no(`a proposal to spawn ${name} is waiting for review`);
  if (input.jobsSince < s.spawnAfterJobs) return no(`${input.jobsSince} of ${s.spawnAfterJobs} paid jobs since the last spawn proposal`);
  if (input.deskBalance === null) return no("the desk's balance could not be read");
  if (input.deskBalance < need)
    return no(`the desk holds ${amount(input.deskBalance)}; a child needs ${amount(s.spawnSeed)} and the desk keeps ${amount(s.spawnReserve)}`);
  return {
    proposal: {
      kind: "spawn",
      name,
      summary: `Spawn ${name} with ${amount(s.spawnSeed)} from ${input.desk.name}`,
      reason: `${input.desk.name} completed ${input.jobsSince} paid jobs since the last spawn proposal and holds ${amount(input.deskBalance)}. The child gets its own account, books and name.`,
      plan: { parent: input.desk.name, label, serviceId: label, seed: s.spawnSeed.toString() } satisfies SpawnPlan,
    },
    progress: { ...progress, note: "proposed" },
  };
}

// ---- reading the fleet ---------------------------------------------------------------------------------------------

const seenInsolvent = new Map<string, number>();

/** When the watcher wrote the name insolvent; else the first pass that saw it so. */
function insolventSince(name: string, nowMs: number): number | null {
  const r = db.prepare("SELECT ts, to_status FROM ens_status_writes WHERE name = ? AND ok = 1 ORDER BY id DESC LIMIT 1").get(name) as
    | { ts: string; to_status: string }
    | undefined;
  if (r?.to_status === "insolvent") return Date.parse(r.ts);
  if (!seenInsolvent.has(name)) seenInsolvent.set(name, nowMs);
  return seenInsolvent.get(name)!;
}

/** Desk jobs paid since the last spawn proposal (each one cleared the desk's margin check before it was taken). */
function deskJobsSince(): number {
  const last = lastProposal("spawn");
  const rows = db.prepare("SELECT agent FROM desk_events WHERE kind = 'revenue' AND ts > ?").all(last?.ts ?? "") as { agent: string }[];
  return rows.filter((r) => isDeskName(r.agent)).length;
}

const deskAccount = () => config.payTo.travelBrief || config.travelBriefAccountId;
const adversarialIds = () => new Set(sellerDefs().filter((d) => d.adversarial).map((d) => d.id));
const canSign = (serviceId: string) => payeeSigner(serviceId) !== null;
const liveChildren = (labels: Set<string>) => listFleetAccounts("child").filter((a) => labels.has(a.label)).length;

// ---- carrying out approved proposals -------------------------------------------------------------------------------

const hashscanTx = (id: string) => (EXPLORER_TX ? EXPLORER_TX + encodeURIComponent(id) : null);
const hashscanAccount = (id: string) => `https://hashscan.io/${config.hedera.network === "mainnet" ? "mainnet" : "testnet"}/account/${id}`;

async function liveInsolvent(name: string) {
  const now = await readAgentNow(name);
  if (now.status !== "insolvent") throw new Rejection(`${name} is ${now.status ?? "without a status"} now, no longer insolvent`);
}

async function repoint(p: Proposal): Promise<void> {
  const plan = p.plan as RepointPlan;
  await liveInsolvent(p.name);
  const labels = await readFleetLabels();
  if (!labels.some((l) => `${l}.${config.ens.parent}` === p.name)) throw new Rejection(`${p.name} is no longer in the fleet`);
  const target = getService(plan.to);
  if (!target) throw new Rejection(`${plan.to} is no longer listed`);
  if (target.verification !== "verified") throw new Rejection(`${plan.to}'s 402 is ${target.verification} now, not verified`);
  const holder = ensRows().find((r) => r.service_id === plan.to);
  if (holder) throw new Rejection(`${plan.to} already stands for ${holder.name}`);
  if (target.payTo !== plan.toPayTo) throw new Rejection(`${plan.to} is paid into ${target.payTo} now, not ${plan.toPayTo} as proposed`);
  const signer = payeeSigner(plan.to);
  if (!signer) throw new Rejection(`this server no longer holds the key of ${plan.to}'s payee`);
  const balance = await usdcBalance(target.payTo);
  if (balance < config.fleet.sellerFloor) throw new Rejection(`${plan.to} holds ${amount(balance)}, below the floor; it would be insolvent too`);
  let calls;
  try {
    calls = await listingRecordCalls(p.name, target, signer);
  } catch (err: any) {
    throw new Rejection(String(err?.message ?? err));
  }
  const tx = await writeFleet(calls, `repoint ${p.name}`);
  startNameEpoch(p.name);
  logAction({ proposalId: p.id, name: p.name, action: `repoint to ${plan.to}`, verdict: "allowed", reason: null, chain: "sepolia", tx, url: etherscanTx(tx) });
  await syncEnsFleet().catch((err) => log("warn", "governance: sync after repoint failed", { error: String(err?.message ?? err) }));
}

async function retire(p: Proposal): Promise<void> {
  const plan = p.plan as RetirePlan;
  await liveInsolvent(p.name);
  const labels = await readFleetLabels();
  if (!labels.includes(plan.label)) throw new Rejection(`${p.name} is no longer in the fleet`);
  const tx = await writeFleet([fleetListCall(labels.filter((l) => l !== plan.label))], `retire ${p.name}`);
  logAction({ proposalId: p.id, name: p.name, action: "dropped from the fleet", verdict: "allowed", reason: null, chain: "sepolia", tx, url: etherscanTx(tx) });
  await syncEnsFleet().catch((err) => log("warn", "governance: sync after retire failed", { error: String(err?.message ?? err) }));
}

export interface SpawnDeps extends CreateDeps {
  balance?: (account: string) => Promise<bigint>;
  transfer?: typeof transferFrom;
  registerListing?: typeof registerChildListing;
}
let spawnDeps: SpawnDeps = {};
/** Tests swap the Hedera side of a spawn. */
export function setSpawnDeps(d: SpawnDeps | null) {
  spawnDeps = d ?? {};
}

async function spawn(p: Proposal): Promise<void> {
  const plan = p.plan as SpawnPlan;
  const balanceOf = spawnDeps.balance ?? usdcBalance;
  const seed = BigInt(plan.seed);
  const from = deskAccount();
  if (!from || !config.travelBriefKey) throw new Rejection("the desk's account or key is not configured");
  const labels = await readFleetLabels();
  if (labels.includes(plan.label)) throw new Rejection(`${plan.label} is already a name in the fleet`);
  if (liveChildren(new Set(labels)) >= config.fleet.spawnMax) throw new Rejection(`the fleet already has the most spawned desks allowed (${config.fleet.spawnMax})`);
  if (getDeskState().status !== "active") throw new Rejection(`the desk is ${getDeskState().status} now`);

  // 1. The child's own account. Created once: a retried spawn finds it again rather than making another.
  const existed = getFleetAccount(plan.serviceId);
  const account = await createFleetAccount({ serviceId: plan.serviceId, label: plan.label, kind: "child", parent: plan.parent }, spawnDeps);
  if (!existed)
    logAction({ proposalId: p.id, name: p.name, action: `account ${account.accountId} created`, verdict: "allowed", reason: null, chain: "hedera", tx: null, url: hashscanAccount(account.accountId) });

  // 2. The seed, from the desk's profit. Skipped if an earlier attempt already paid it.
  const held = await balanceOf(account.accountId);
  if (held < seed) {
    const deskHeld = await balanceOf(from);
    if (deskHeld < seed + config.fleet.spawnReserve)
      throw new Rejection(`the desk holds ${amount(deskHeld)}; seeding ${amount(seed)} would leave less than ${amount(config.fleet.spawnReserve)}`);
    const out = await (spawnDeps.transfer ?? transferFrom)({ from, key: parsePrivateKey(config.travelBriefKey), to: account.accountId, amount: seed - held });
    if (out.outcome !== "settled") throw new Error(`seeding ${account.accountId} ${out.outcome}: ${out.reason}${out.transactionId ? ` (${out.transactionId})` : ""}`);
    logAction({
      proposalId: p.id,
      name: p.name,
      action: `seeded ${amount(seed - held)} from ${from}`,
      verdict: "allowed",
      reason: null,
      chain: "hedera",
      tx: out.transactionId,
      url: hashscanTx(out.transactionId),
    });
  }

  // 3. Its listing, probed like any other before anyone pays it.
  const listing = await (spawnDeps.registerListing ?? registerChildListing)(account);
  if (listing.verification !== "verified") throw new Error(`${listing.id}'s 402 did not verify: ${listing.verificationNote}`);

  // 4. Its name: records with its own consent, and the parent's fleet list, in one transaction.
  const name = childName(plan.label);
  const calls = [...(await listingRecordCalls(name, listing, privateKeyToAccount(fleetKey(plan.serviceId)))), fleetListCall([...labels, plan.label])];
  const tx = await writeFleet(calls, `spawn ${name}`);
  logAction({ proposalId: p.id, name, action: `name written, added to the fleet`, verdict: "allowed", reason: null, chain: "sepolia", tx, url: etherscanTx(tx) });

  // 5. Its first status in its own books.
  await publishStatus({ agent: name, status: "active", runwayHours: 0, balanceUnits: (await balanceOf(account.accountId)).toString() }).catch(() => {});
  await syncEnsFleet().catch((err) => log("warn", "governance: sync after spawn failed", { error: String(err?.message ?? err) }));
}

setExecutor("repoint", repoint);
setExecutor("retire", retire);
setExecutor("spawn", spawn);

// ---- one pass ------------------------------------------------------------------------------------------------------

export interface LoopRun {
  at: string;
  sellers: SellerStatusRun[];
  watching: Watching[];
  spawn: SpawnProgress | null;
  filed: { id: number; kind: string; name: string }[];
  expired: number;
}

let lastRun: LoopRun | { at: string; error: string } | null = null;
let running = false;
export const lastLoopRun = () => lastRun;

export async function governanceTick(nowMs = Date.now()): Promise<LoopRun> {
  if (running) throw new Error("a governance pass is already running");
  running = true;
  try {
    const expired = expireProposals(nowMs);
    const sellers = await publishSellerStatuses();
    if (!fleetSnapshot()) await syncEnsFleet();
    const agents = fleetSnapshot()?.agents ?? [];
    const parent = config.ens.parent;
    const open = new Set(openProposals().map((p) => p.name));
    const fleetServiceIds = new Set(ensRows().map((r) => r.service_id));

    const prune = planPrune({
      members: agents.map((a) => ({ name: a.name, status: a.status, serviceId: a.context?.id ?? null })),
      insolventSince: (name) => insolventSince(name, nowMs),
      listings: searchServices(),
      fleetServiceIds,
      adversarial: adversarialIds(),
      canSign,
      open,
      nowMs,
      pruneAfterMs: config.fleet.pruneAfterMin * 60_000,
      parent,
    });
    for (const name of [...seenInsolvent.keys()]) if (!agents.some((a) => a.name === name && a.status === "insolvent")) seenInsolvent.delete(name);

    const labels = new Set(agents.map((a) => a.name.slice(0, a.name.length - parent.length - 1)));
    const desk = agents.find((a) => a.context?.id === BRIEF_ID) ?? null;
    let deskBalance: bigint | null = null;
    try {
      deskBalance = deskAccount() ? await usdcBalance(deskAccount()) : null;
    } catch {
      deskBalance = null;
    }
    const spawnPlan = planSpawn({
      desk: desk ? { name: desk.name, status: desk.status } : null,
      deskBalance,
      jobsSince: deskJobsSince(),
      children: liveChildren(labels),
      labelsInUse: labels,
      open,
      parent,
      settings: config.fleet,
    });

    const filed: LoopRun["filed"] = [];
    for (const np of [...prune.proposals, ...(spawnPlan.proposal ? [spawnPlan.proposal] : [])]) {
      const p = propose(np, nowMs);
      if (p) filed.push({ id: p.id, kind: p.kind, name: p.name });
    }
    const run: LoopRun = { at: new Date(nowMs).toISOString(), sellers, watching: prune.watching, spawn: spawnPlan.progress, filed, expired };
    lastRun = run;
    return run;
  } catch (err: any) {
    lastRun = { at: new Date(nowMs).toISOString(), error: String(err?.message ?? err).slice(0, 200) };
    throw err;
  } finally {
    running = false;
  }
}

export const governanceEnabled = () => config.ens.watch && process.env.GOVERNANCE_LOOP !== "0";

let timer: NodeJS.Timeout | null = null;
export function startGovernanceLoop() {
  if (timer || !governanceEnabled()) return;
  const failed = failInterruptedProposals();
  if (failed) log("warn", "governance: proposals interrupted by a restart were marked failed", { count: failed });
  const tick = async () => {
    if (running) return;
    try {
      await governanceTick();
      workerTick("governance");
    } catch (err: any) {
      workerTick("governance", false);
      log("warn", "governance: pass failed", { error: String(err?.message ?? err).slice(0, 200) });
    }
  };
  timer = setInterval(tick, Math.max(15, config.fleet.intervalSec) * 1000);
  timer.unref();
  // After the first ENS sync and watcher pass.
  setTimeout(tick, 20_000).unref();
}
