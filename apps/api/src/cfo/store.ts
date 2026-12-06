import { AccountId, Client, TopicMessageSubmitTransaction } from "@hiero-ledger/sdk";
import { config, fleetName } from "../config.js";
import { db } from "../db.js";
import { operatorConfigured, parsePrivateKey } from "../hedera/operator.js";
import { log } from "../log.js";
import { currentCtx } from "./ctx.js";
import type { PriceSample } from "./model.js";

/**
 * The CFO's decision log: every tick's inputs, what was proposed, what the guardrails said and what happened, in
 * SQLite and (when CFO_AUDIT_TOPIC is set) on its own HCS topic, so the reasoning is public and can't be rewritten.
 */

db.exec(`
CREATE TABLE IF NOT EXISTS cfo_decisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  trigger TEXT NOT NULL,
  source TEXT NOT NULL,
  action TEXT NOT NULL,
  reason TEXT NOT NULL,
  verdict TEXT NOT NULL,
  status TEXT NOT NULL,
  inputs TEXT NOT NULL,
  steps TEXT NOT NULL DEFAULT '[]',
  error TEXT,
  hcs_tx_id TEXT,
  hcs_sequence INTEGER,
  decided_by TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cfo_decisions_status ON cfo_decisions (status);
CREATE TABLE IF NOT EXISTS cfo_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`);
// Per-firm CFOs: "" is Autark's own. Existing rows belong to it.
if (!(db.prepare("PRAGMA table_info(cfo_decisions)").all() as { name: string }[]).some((c) => c.name === "firm")) {
  db.exec("ALTER TABLE cfo_decisions ADD COLUMN firm TEXT NOT NULL DEFAULT ''");
}
db.exec("CREATE INDEX IF NOT EXISTS idx_cfo_decisions_firm ON cfo_decisions (firm, id)");

const firmNow = () => currentCtx().firm;

/**
 * executed: money moved. held: the decision was to hold. refused: a guardrail stopped it. pending: waits for a human.
 * rejected: a human said no. failed: it was sent and did not complete (or never got sent). running: being carried out.
 * expired: a pending move nobody answered within 30 minutes.
 */
export type DecisionStatus = "running" | "executed" | "held" | "refused" | "pending" | "rejected" | "failed" | "expired";

export interface DecisionRow {
  id: number;
  ts: string;
  trigger: string;
  /** Who proposed the action: "llm", "rules" (baseline or LLM unavailable), "circuit-breaker", or "manual". */
  source: string;
  action: Record<string, unknown>;
  reason: string;
  verdict: { allowed: boolean; needsApproval: boolean; emergency: boolean; reasons: string[] };
  status: DecisionStatus;
  inputs: Record<string, unknown>;
  steps: { step: string; hash: string; url: string }[];
  error: string | null;
  hcs_tx_id: string | null;
  hcs_sequence: number | null;
  decided_by: string | null;
  updated_at: string;
}

const parse = (r: any): DecisionRow => ({
  ...r,
  action: JSON.parse(r.action),
  verdict: JSON.parse(r.verdict),
  inputs: JSON.parse(r.inputs),
  steps: JSON.parse(r.steps),
});

export function insertDecision(d: Omit<DecisionRow, "id" | "hcs_tx_id" | "hcs_sequence" | "updated_at" | "decided_by">): DecisionRow {
  const now = new Date().toISOString();
  const info = db
    .prepare(
      `INSERT INTO cfo_decisions (ts, trigger, source, action, reason, verdict, status, inputs, steps, error, updated_at, firm)
       VALUES (@ts, @trigger, @source, @action, @reason, @verdict, @status, @inputs, @steps, @error, @now, @firm)`,
    )
    .run({
      ...d,
      action: JSON.stringify(d.action),
      verdict: JSON.stringify(d.verdict),
      inputs: JSON.stringify(d.inputs),
      steps: JSON.stringify(d.steps),
      now,
      firm: firmNow(),
    });
  return getDecision(Number(info.lastInsertRowid))!;
}

export function updateDecision(id: number, patch: Partial<Pick<DecisionRow, "status" | "steps" | "error" | "hcs_tx_id" | "hcs_sequence" | "decided_by">>) {
  const cur = getDecision(id);
  if (!cur) return null;
  const next = { ...cur, ...patch };
  db.prepare(
    `UPDATE cfo_decisions SET status = @status, steps = @steps, error = @error, hcs_tx_id = @hcs_tx_id, hcs_sequence = @hcs_sequence,
     decided_by = @decided_by, updated_at = @now WHERE id = @id`,
  ).run({
    id,
    status: next.status,
    steps: JSON.stringify(next.steps),
    error: next.error,
    hcs_tx_id: next.hcs_tx_id,
    hcs_sequence: next.hcs_sequence,
    decided_by: next.decided_by,
    now: new Date().toISOString(),
  });
  return getDecision(id);
}

/** Only the current firm's own decisions: one firm can never read or act on another's by id. */
export function getDecision(id: number): DecisionRow | null {
  const r = db.prepare("SELECT * FROM cfo_decisions WHERE id = ? AND firm = ?").get(id, firmNow());
  return r ? parse(r) : null;
}

export function listDecisions(limit = 50): DecisionRow[] {
  return (db.prepare("SELECT * FROM cfo_decisions WHERE firm = ? ORDER BY id DESC LIMIT ?").all(firmNow(), limit) as any[]).map(parse);
}

export function pendingDecisions(): DecisionRow[] {
  return (db.prepare("SELECT * FROM cfo_decisions WHERE status = 'pending' AND firm = ? ORDER BY id ASC").all(firmNow()) as any[]).map(parse);
}

/**
 * When the CFO last moved money, for the cooldown: the time a move finished, not when it was proposed (an approved
 * move may have waited half an hour). A failed move counts too, since part of it may have gone through.
 */
export function lastMoveMs(): number | null {
  const r = db
    .prepare(
      `SELECT MAX(updated_at) AS at FROM cfo_decisions
       WHERE firm = ? AND json_extract(action, '$.kind') != 'hold' AND (status = 'executed' OR (status = 'failed' AND json_array_length(steps) > 0))`,
    )
    .get(firmNow()) as { at: string | null } | undefined;
  return r?.at ? Date.parse(r.at) : null;
}

/** HBAR spent on DCA buys since `sinceMs`. A failed buy that sent its swap counts: the money may have gone. */
export function boughtSince(sinceMs: number): bigint {
  const rows = db
    .prepare(
      `SELECT json_extract(action, '$.amount') AS amount FROM cfo_decisions
       WHERE firm = ? AND json_extract(action, '$.kind') = 'buy' AND updated_at >= ? AND (status IN ('executed', 'running') OR (status = 'failed' AND json_array_length(steps) > 0))`,
    )
    .all(firmNow(), new Date(sinceMs).toISOString()) as { amount: string }[];
  return rows.reduce((sum, r) => sum + BigInt(r.amount), 0n);
}

/** SAUCE (base units) bought by DCA. It is the CFO's holding, kept apart from what staking moves in and out. */
export const dcaSauce = (): bigint => BigInt(getState("dca_sauce") ?? "0");
export const addDcaSauce = (amount: bigint) => setState("dca_sauce", String(dcaSauce() + amount));

/**
 * A user's CFO shares its wallet with the user's own DCA savings, so it may only move the SAUCE its own swaps and
 * unstakes produced ("loose_sauce"); everything else in the wallet is the user's. Autark's CFO owns its whole wallet.
 */
export const cfoLooseSauce = (): bigint => BigInt(getState("loose_sauce") ?? "0");
export function addCfoLooseSauce(delta: bigint) {
  const next = cfoLooseSauce() + delta;
  setState("loose_sauce", String(next > 0n ? next : 0n));
}

/** SAUCE in the wallet the current CFO may stake or sell: not what it bought to hold, and for a user's CFO only its own. */
export function movableSauce(walletSauce: bigint): bigint {
  const held = dcaSauce() < walletSauce ? dcaSauce() : walletSauce;
  const loose = walletSauce - held;
  if (currentCtx().isDefault) return loose;
  const own = cfoLooseSauce();
  return own < loose ? own : loose;
}

/** SAUCE a user's CFO holds in their wallet (its buys and its loose SAUCE); DCA's "sell all" must leave it. */
export function cfoSauceOf(user: string): bigint {
  const read = (k: string) => (db.prepare("SELECT value FROM cfo_state WHERE key = ?").get(`${user.toLowerCase()}:${k}`) as { value: string } | undefined)?.value;
  return BigInt(read("dca_sauce") ?? "0") + BigInt(read("loose_sauce") ?? "0");
}

const SAMPLES_KEPT = 48;
const SAMPLE_MAX_AGE_MS = 7 * 24 * 3_600_000;

export function priceHistory(nowMs = Date.now(), key = "sauce_history"): PriceSample[] {
  const all = JSON.parse(getState(key) ?? "[]") as PriceSample[];
  return all.filter((s) => nowMs - s.ts <= SAMPLE_MAX_AGE_MS);
}

/** Looks closer together than `minGapMs` are not recorded: pressing "Decide now" repeatedly is not price history. */
export function recordPrice(price: number, nowMs = Date.now(), key = "sauce_history", minGapMs = 5 * 60_000) {
  const history = priceHistory(nowMs, key);
  const last = history[history.length - 1];
  if (last && nowMs - last.ts < minGapMs) return;
  setState(key, JSON.stringify([...history, { ts: nowMs, price }].slice(-SAMPLES_KEPT)));
}

/** Moves left "running" by a crash or restart: marked failed so they are not mistaken for live ones. Returns their ids. */
export function failInterrupted(): number[] {
  const rows = db.prepare("SELECT id FROM cfo_decisions WHERE status = 'running'").all() as { id: number }[];
  const stop = db.prepare("UPDATE cfo_decisions SET status = 'failed', error = ?, updated_at = ? WHERE id = ?");
  for (const r of rows) stop.run("interrupted by a server restart; check its transactions on HashScan", new Date().toISOString(), r.id);
  return rows.map((r) => r.id);
}

const stateKey = (key: string) => (firmNow() ? `${firmNow()}:${key}` : key);

export function getState(key: string): string | null {
  const r = db.prepare("SELECT value FROM cfo_state WHERE key = ?").get(stateKey(key)) as { value: string } | undefined;
  return r?.value ?? null;
}

export function setState(key: string, value: string) {
  db.prepare("INSERT INTO cfo_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(stateKey(key), value);
}

// ---------------------------------------------------------------------------------------------------------------------
// HCS audit topic
// ---------------------------------------------------------------------------------------------------------------------

export const CFO_AGENT = fleetName("cfo");
const agentNow = () => (firmNow() ? currentCtx().agent : CFO_AGENT);

let client: Client | null = null;
function auditClient(): Client | null {
  if (!config.cfo.auditTopic || !operatorConfigured()) return null;
  if (client) return client;
  client = Client.forName(config.hedera.network);
  client.setOperator(AccountId.fromString(config.hedera.operatorId), parsePrivateKey(config.hedera.operatorKey));
  return client;
}

/** The compact public record of one decision (the full inputs stay in SQLite and on the /cfo API). */
export function auditMessage(d: DecisionRow): Record<string, unknown> {
  return {
    v: 1,
    ts: d.updated_at,
    agent: agentNow(),
    kind: "decision",
    id: d.id,
    trigger: d.trigger,
    source: d.source,
    action: d.action,
    status: d.status,
    reason: d.reason.slice(0, 300),
    guardrails: d.verdict.reasons.slice(0, 3).map((r) => r.slice(0, 160)),
    txs: d.steps.map((s) => s.hash),
    ...((d.inputs as any)?.dcaSignal ? { dca: (d.inputs as any).dcaSignal } : {}),
    ...(d.decided_by ? { decidedBy: d.decided_by } : {}),
    ...((d.inputs as any)?.drill ? { drill: (d.inputs as any).drill } : {}),
  };
}

/** Puts another record on the same audit topic (users' DCA decisions). Returns its sequence number; never throws. */
export async function publishAudit(message: Record<string, unknown>): Promise<number | null> {
  const c = auditClient();
  if (!c) return null;
  try {
    const res = await new TopicMessageSubmitTransaction().setTopicId(config.cfo.auditTopic).setMessage(JSON.stringify(message)).execute(c);
    const receipt = await res.getReceipt(c);
    return receipt.topicSequenceNumber != null ? Number(receipt.topicSequenceNumber) : null;
  } catch (err: any) {
    log("warn", "audit submit failed", { error: String(err?.message ?? err).slice(0, 200) });
    return null;
  }
}

/** Writes a decision's final state to the audit topic and records where it landed. Never throws. */
export async function publishDecision(d: DecisionRow): Promise<DecisionRow> {
  const c = auditClient();
  if (!c) return d;
  try {
    const res = await new TopicMessageSubmitTransaction().setTopicId(config.cfo.auditTopic).setMessage(JSON.stringify(auditMessage(d))).execute(c);
    const receipt = await res.getReceipt(c);
    return (
      updateDecision(d.id, {
        hcs_tx_id: res.transactionId.toString(),
        hcs_sequence: receipt.topicSequenceNumber != null ? Number(receipt.topicSequenceNumber) : null,
      }) ?? d
    );
  } catch (err: any) {
    log("warn", "cfo: audit submit failed; decision kept in SQLite", { error: String(err?.message ?? err).slice(0, 200) });
    return d;
  }
}

export function auditExplorerUrl(): string | null {
  return config.cfo.auditTopic ? `https://hashscan.io/${config.hedera.network}/topic/${config.cfo.auditTopic}` : null;
}
