import type { AgentStatus, AutarkEvent, StatusEvent } from "@autark/core";
import { dnsEncode, permissionedResolverAbi, TEXT } from "@autark/ens";
import { createPublicClient, createWalletClient, type Hex, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { readLedger } from "../cfo/ledger.js";
import { asDesk, isDeskName } from "../desk/hcs.js";
import { config } from "../config.js";
import { db } from "../db.js";
import { log } from "../log.js";
import { workerTick } from "../workers.js";
import { fleetSnapshot, readAgentNow, syncEnsFleet } from "./ens.js";

/**
 * The ENS status watcher. Each agent publishes its own status (active, paused, insolvent) to the fleet's HCS topic;
 * this copies the latest one onto the agent's ENS name as `agent-status`. Anyone resolving the name, including this
 * marketplace's own payment check, then refuses to pay a paused or insolvent agent before signing anything.
 *
 * - Only messages paid for by the fleet's own publishers count: the topic has no submit key.
 * - A move away from `active` is written at once. A move back to `active` waits until `minGapMs` after the
 *   name's last change, so an agent hovering at a threshold does not cost a Sepolia transaction every minute.
 * - `replaced-by:<name>` is a person's decision and is never overwritten.
 * - Every write is simulated first, then sent with the fleet's ENS admin key, and logged with its transaction.
 */

export interface StatusClaim {
  agent: string;
  status: AgentStatus;
  ts: string;
  runwayHours: number;
}

export interface PlannedWrite {
  name: string;
  from: string | null;
  to: AgentStatus;
  claim: StatusClaim;
}

export interface LastWrite {
  atMs: number;
  to: string;
  ok: boolean;
}

const STATUSES: readonly string[] = ["active", "paused", "insolvent"];
/** A claim dated further than this into the future is ignored: a wrong clock should not decide a name's status. */
const FUTURE_SLACK_MS = 5 * 60_000;

/** The latest status each agent published (events arrive oldest first, so the last one wins). */
export function latestClaims(events: AutarkEvent[], nowMs = Date.now()): Map<string, StatusClaim> {
  const out = new Map<string, StatusClaim>();
  for (const e of events) {
    if (e.kind !== "status" || !STATUSES.includes(e.status)) continue;
    const at = Date.parse(e.ts);
    if (!Number.isFinite(at) || at > nowMs + FUTURE_SLACK_MS) continue;
    const prev = out.get(e.agent);
    if (prev && Date.parse(prev.ts) > at) continue;
    const s = e as StatusEvent;
    out.set(e.agent, { agent: s.agent, status: s.status, ts: s.ts, runwayHours: s.runwayHours });
  }
  return out;
}

/**
 * A name's claims count only from the time it last changed hands. Once a name is repointed to another agent, the
 * statuses its former agent published under it (an `insolvent` that got it pruned, say) say nothing about the new one.
 */
export function claimsSince(events: AutarkEvent[], since: (name: string) => number | null): AutarkEvent[] {
  return events.filter((e) => {
    if (e.kind !== "status") return true;
    const from = since(e.agent);
    return from === null || Date.parse(e.ts) >= from;
  });
}

/** Which names need a new `agent-status`, and why the others are left alone. Pure, so the rules are unit-tested. */
export function planWrites(
  claims: Map<string, StatusClaim>,
  fleet: { name: string; status: string | null }[],
  lastWrite: (name: string) => LastWrite | null,
  nowMs: number,
  minGapMs: number,
): { writes: PlannedWrite[]; skips: { name: string; reason: string }[] } {
  const writes: PlannedWrite[] = [];
  const skips: { name: string; reason: string }[] = [];
  const members = new Map(fleet.map((m) => [m.name, m.status]));
  for (const claim of claims.values()) {
    if (!members.has(claim.agent)) {
      skips.push({ name: claim.agent, reason: "not a name in the fleet" });
      continue;
    }
    const current = members.get(claim.agent) ?? null;
    if (current === claim.status || (current === null && claim.status === "active")) continue;
    if (current?.startsWith("replaced-by:")) {
      skips.push({ name: claim.agent, reason: `${current} was set by a person; the watcher leaves it` });
      continue;
    }
    const last = lastWrite(claim.agent);
    const since = last ? nowMs - last.atMs : Number.POSITIVE_INFINITY;
    if (last && !last.ok && last.to === claim.status && since < minGapMs) {
      skips.push({ name: claim.agent, reason: `writing ${claim.status} failed ${Math.round(since / 1000)}s ago; retrying after ${minGapMs / 60_000} min` });
      continue;
    }
    if (claim.status === "active" && since < minGapMs) {
      skips.push({ name: claim.agent, reason: `back to active, but the name changed ${Math.round(since / 1000)}s ago; waiting ${minGapMs / 60_000} min` });
      continue;
    }
    writes.push({ name: claim.agent, from: current, to: claim.status, claim });
  }
  return { writes, skips };
}

// ---- writes on Sepolia ----------------------------------------------------------------------------------------------

db.exec(`
CREATE TABLE IF NOT EXISTS ens_status_writes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  name TEXT NOT NULL,
  from_status TEXT,
  to_status TEXT NOT NULL,
  claim_ts TEXT NOT NULL,
  runway_hours REAL,
  tx_hash TEXT,
  ok INTEGER NOT NULL,
  error TEXT
);
`);

export interface StatusWriteRow {
  id: number;
  ts: string;
  name: string;
  from_status: string | null;
  to_status: string;
  claim_ts: string;
  runway_hours: number | null;
  tx_hash: string | null;
  ok: number;
  error: string | null;
}

db.exec(`
CREATE TABLE IF NOT EXISTS ens_name_epochs (
  name TEXT PRIMARY KEY,
  since TEXT NOT NULL
);
`);

/** Marks the moment a name changed hands (a repoint): earlier status claims under it no longer count. */
export function startNameEpoch(name: string, at = new Date()) {
  db.prepare("INSERT INTO ens_name_epochs (name, since) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET since = excluded.since").run(name, at.toISOString());
}
export function nameEpoch(name: string): number | null {
  const r = db.prepare("SELECT since FROM ens_name_epochs WHERE name = ?").get(name) as { since: string } | undefined;
  return r ? Date.parse(r.since) : null;
}

export const listStatusWrites = (limit = 20) => db.prepare("SELECT * FROM ens_status_writes ORDER BY id DESC LIMIT ?").all(limit) as StatusWriteRow[];

function lastWriteOf(name: string): LastWrite | null {
  const r = db.prepare("SELECT ts, to_status, ok FROM ens_status_writes WHERE name = ? ORDER BY id DESC LIMIT 1").get(name) as
    | { ts: string; to_status: string; ok: number }
    | undefined;
  return r ? { atMs: Date.parse(r.ts), to: r.to_status, ok: r.ok === 1 } : null;
}

function recordWrite(w: PlannedWrite, txHash: string | null, error: string | null) {
  db.prepare(
    `INSERT INTO ens_status_writes (ts, name, from_status, to_status, claim_ts, runway_hours, tx_hash, ok, error)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(new Date().toISOString(), w.name, w.from, w.to, w.claim.ts, w.claim.runwayHours, txHash, error ? 0 : 1, error);
}

/** Sends one `setText(name, "agent-status", status)`; throws with the transaction hash when it was sent but failed. */
export type StatusWriter = (name: string, status: AgentStatus) => Promise<Hex>;

export class WriteError extends Error {
  constructor(
    message: string,
    readonly hash: Hex | null,
  ) {
    super(message);
  }
}

const sepoliaWriter: StatusWriter = async (name, status) => {
  const account = privateKeyToAccount(config.ens.adminKey as Hex);
  const transport = http(config.ens.rpc, { timeout: 30_000 });
  const pub = createPublicClient({ chain: sepolia, transport });
  const wallet = createWalletClient({ chain: sepolia, transport, account });
  // Simulated first: a write the resolver would refuse (wrong key, wrong resolver) is never sent.
  const { request } = await pub.simulateContract({
    address: config.ens.resolver as Hex,
    abi: permissionedResolverAbi,
    functionName: "setText",
    args: [dnsEncode(name), TEXT.status, status],
    account,
  });
  const hash = await wallet.writeContract(request);
  try {
    const r = await pub.waitForTransactionReceipt({ hash, timeout: 180_000 });
    if (r.status !== "success") throw new WriteError("reverted", hash);
  } catch (err: any) {
    throw err instanceof WriteError ? err : new WriteError(`sent, not confirmed: ${String(err?.message ?? err).slice(0, 120)}`, hash);
  }
  return hash;
};

let writer: StatusWriter = sepoliaWriter;
/** Tests swap in a writer without a chain. */
export function setStatusWriter(w: StatusWriter | null) {
  writer = w ?? sepoliaWriter;
}

// ---- one pass ------------------------------------------------------------------------------------------------------

export const MIN_GAP_MS = 5 * 60_000;

export interface WatchRun {
  at: string;
  ledger: { source: "hcs" | "local"; topic: string | null; lastSequence: number | null; untrusted: number };
  claims: StatusClaim[];
  written: { name: string; from: string | null; to: string; tx: string }[];
  failed: { name: string; to: string; error: string; tx: string | null }[];
  skips: { name: string; reason: string }[];
}

let lastRun: WatchRun | { at: string; error: string } | null = null;
let running = false;

export async function watchOnce(nowMs = Date.now()): Promise<WatchRun> {
  if (running) throw new Error("a watcher pass is already running");
  running = true;
  try {
    const ledger = await readLedger({ sinceMs: nowMs - 30 * 24 * 3_600_000, maxPages: 5 });
    if (!fleetSnapshot()) await syncEnsFleet();
    const fleet = (fleetSnapshot()?.agents ?? []).map((a) => ({ name: a.name, status: a.status }));
    // The desk publishes under its current name, but until ens:register moves it the fleet still lists a former one
    // (and the other way round): its statuses under any of its names go to whichever one the fleet lists now.
    const deskName = fleet.find((m) => isDeskName(m.name))?.name;
    const claims = latestClaims(claimsSince(asDesk(ledger.events, deskName), nameEpoch), nowMs);
    const plan = planWrites(claims, fleet, lastWriteOf, nowMs, MIN_GAP_MS);
    const run: WatchRun = {
      at: new Date(nowMs).toISOString(),
      ledger: { source: ledger.source, topic: ledger.topic, lastSequence: ledger.lastSequence, untrusted: ledger.untrusted },
      claims: [...claims.values()],
      written: [],
      failed: [],
      skips: plan.skips,
    };
    for (const w of plan.writes) {
      // The fleet snapshot can be a minute old: read the name again so a change someone else just made is not undone.
      const now = await readAgentNow(w.name);
      if (now.status === w.to) continue;
      if (now.status?.startsWith("replaced-by:")) {
        run.skips.push({ name: w.name, reason: `${now.status} was set by a person; the watcher leaves it` });
        continue;
      }
      const write = { ...w, from: now.status };
      try {
        const tx = await writer(w.name, w.to);
        recordWrite(write, tx, null);
        run.written.push({ name: w.name, from: write.from, to: w.to, tx });
        log("info", "ens watcher: status written", { name: w.name, from: write.from, to: w.to, tx });
      } catch (err: any) {
        const tx = err instanceof WriteError ? err.hash : null;
        const error = String(err?.shortMessage ?? err?.message ?? err).slice(0, 200);
        recordWrite(write, tx, error);
        run.failed.push({ name: w.name, to: w.to, error, tx });
        log("warn", "ens watcher: status write failed", { name: w.name, to: w.to, error });
      }
    }
    // The listings and the payment check follow the names: re-read them now rather than at the next sync.
    if (run.written.length) await syncEnsFleet().catch(() => {});
    lastRun = run;
    return run;
  } catch (err: any) {
    lastRun = { at: new Date(nowMs).toISOString(), error: String(err?.message ?? err).slice(0, 200) };
    throw err;
  } finally {
    running = false;
  }
}

const etherscanTx = (hash: string) => `https://sepolia.etherscan.io/tx/${hash}`;

export function watcherView() {
  return {
    enabled: config.ens.watch,
    intervalSec: config.ens.watchIntervalSec,
    topic: config.hcs.ledgerTopic || null,
    publishers: config.hcs.ledgerPublishers,
    minGapMin: MIN_GAP_MS / 60_000,
    lastRun,
    writes: listStatusWrites().map((r) => ({
      id: r.id,
      ts: r.ts,
      name: r.name,
      from: r.from_status,
      to: r.to_status,
      claimTs: r.claim_ts,
      runwayHours: r.runway_hours,
      ok: r.ok === 1,
      error: r.error,
      tx: r.tx_hash,
      url: r.tx_hash ? etherscanTx(r.tx_hash) : null,
    })),
  };
}

let timer: NodeJS.Timeout | null = null;

/** Runs a pass every ENS_WATCH_INTERVAL_SEC (60 s) while the watcher is configured. */
export function startEnsWatcher() {
  if (timer || !config.ens.watch) return;
  const tick = async () => {
    if (running) return;
    try {
      await watchOnce();
      workerTick("ens-watcher");
    } catch (err: any) {
      workerTick("ens-watcher", false);
      log("warn", "ens watcher: pass failed", { error: String(err?.message ?? err).slice(0, 200) });
    }
  };
  timer = setInterval(tick, Math.max(15, config.ens.watchIntervalSec) * 1000);
  timer.unref();
  // After the first ENS sync has had a moment to read the fleet.
  setTimeout(tick, 5_000).unref();
}
