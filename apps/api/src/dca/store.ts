import { db } from "../db.js";

/** Each user's DCA settings and the log of every decision their agent made. */
db.exec(`
CREATE TABLE IF NOT EXISTS dca_settings (
  user_address TEXT PRIMARY KEY,
  max_buy TEXT NOT NULL,
  daily_budget TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS dca_decisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  user_address TEXT NOT NULL,
  account TEXT NOT NULL,
  kind TEXT NOT NULL,
  source TEXT NOT NULL,
  amount TEXT NOT NULL DEFAULT '0',
  reason TEXT NOT NULL,
  status TEXT NOT NULL,
  note TEXT,
  steps TEXT NOT NULL DEFAULT '[]',
  hcs_sequence INTEGER
);
CREATE INDEX IF NOT EXISTS idx_dca_user ON dca_decisions (user_address, id);
CREATE INDEX IF NOT EXISTS idx_dca_account ON dca_decisions (account, ts);
`);

export interface DcaDecision {
  id: number;
  ts: string;
  user_address: string;
  account: string;
  token: string;
  kind: "buy" | "hold" | "sell";
  /** "llm", "rules" (no model answered) or "you" (a sale the user asked for). */
  source: string;
  /** Tinybars for a buy; the token's base units for a sale. */
  amount: string;
  reason: string;
  status: "running" | "executed" | "held" | "refused" | "failed";
  note: string | null;
  steps: { step: string; hash: string; url: string }[];
  hcs_sequence: number | null;
}

const parse = (r: any): DcaDecision => ({ ...r, steps: JSON.parse(r.steps) });

export function addDecision(d: Omit<DcaDecision, "id" | "ts" | "steps" | "hcs_sequence" | "note"> & { note?: string | null }): DcaDecision {
  const info = db
    .prepare(
      `INSERT INTO dca_decisions (ts, user_address, account, token, kind, source, amount, reason, status, note)
       VALUES (@ts, @user_address, @account, @token, @kind, @source, @amount, @reason, @status, @note)`,
    )
    .run({ ...d, note: d.note ?? null, ts: new Date().toISOString(), user_address: d.user_address.toLowerCase(), account: d.account.toLowerCase() });
  return getById(Number(info.lastInsertRowid));
}

const getById = (id: number) => parse(db.prepare("SELECT * FROM dca_decisions WHERE id = ?").get(id));

export function patchDecision(id: number, patch: Partial<Pick<DcaDecision, "status" | "note" | "steps" | "hcs_sequence">>): DcaDecision {
  const next = { ...getById(id), ...patch };
  db.prepare("UPDATE dca_decisions SET status = ?, note = ?, steps = ?, hcs_sequence = ? WHERE id = ?").run(next.status, next.note, JSON.stringify(next.steps), next.hcs_sequence, id);
  return getById(id);
}

export const listFor = (user: string, limit = 10): DcaDecision[] =>
  (db.prepare("SELECT * FROM dca_decisions WHERE user_address = ? ORDER BY id DESC LIMIT ?").all(user.toLowerCase(), limit) as any[]).map(parse);

/** Added after the first version: which token a decision was about. */
const columns = (db.prepare("PRAGMA table_info(dca_decisions)").all() as { name: string }[]).map((c) => c.name);
if (!columns.includes("token")) db.exec("ALTER TABLE dca_decisions ADD COLUMN token TEXT NOT NULL DEFAULT 'SAUCE'");

const settingColumns = (db.prepare("PRAGMA table_info(dca_settings)").all() as { name: string }[]).map((c) => c.name);
if (!settingColumns.includes("share_pct")) db.exec("ALTER TABLE dca_settings ADD COLUMN share_pct INTEGER NOT NULL DEFAULT 20");

export interface DcaSettings {
  maxBuy: bigint;
  /** Percent of recent earnings the user sets aside to save. */
  sharePct: number;
}

export function getSettings(user: string): DcaSettings | null {
  const r = db.prepare("SELECT max_buy, share_pct FROM dca_settings WHERE user_address = ?").get(user.toLowerCase()) as { max_buy: string; share_pct: number } | undefined;
  return r ? { maxBuy: BigInt(r.max_buy), sharePct: r.share_pct } : null;
}

export function saveSettings(user: string, maxBuy: bigint, sharePct: number) {
  // daily_budget is left from the first version of this table and is no longer read.
  db.prepare(
    "INSERT INTO dca_settings (user_address, max_buy, daily_budget, share_pct) VALUES (?, ?, '0', ?) ON CONFLICT(user_address) DO UPDATE SET max_buy = excluded.max_buy, share_pct = excluded.share_pct",
  ).run(user.toLowerCase(), maxBuy.toString(), sharePct);
}

/** A buy that was, or may have been, paid for. */
const SPENT = "kind = 'buy' AND (status IN ('executed', 'running') OR (status = 'failed' AND json_array_length(steps) > 0))";

/** Tinybars a wallet put into DCA buys since `since` (ISO time). */
export function dcaSpentSince(since: string, account?: string): bigint {
  if (!account) return 0n;
  const rows = db.prepare(`SELECT amount FROM dca_decisions WHERE account = ? AND ts >= ? AND ${SPENT}`).all(account.toLowerCase(), since) as { amount: string }[];
  return rows.reduce((sum, r) => sum + BigInt(r.amount), 0n);
}

export function lastBuyMs(user: string): number | null {
  const r = db.prepare(`SELECT MAX(ts) AS at FROM dca_decisions WHERE user_address = ? AND ${SPENT}`).get(user.toLowerCase()) as { at: string | null };
  return r.at ? Date.parse(r.at) : null;
}

/** Buys and sales cut off by a restart: marked failed so they are not mistaken for live ones. */
export const failInterruptedDca = () =>
  db.prepare("UPDATE dca_decisions SET status = 'failed', note = 'interrupted by a server restart; check your wallet on HashScan' WHERE status = 'running'").run().changes;
