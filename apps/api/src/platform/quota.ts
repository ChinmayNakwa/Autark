import { db } from "../db.js";

/**
 * Daily caps on the on-chain setup the platform pays for when someone signs in (a free, anonymous step): a Hedera
 * account for an agent wallet or a desk, a firm's ENS name with its own resolver, a Warden on Sepolia. Each user gets
 * each at most once anyway; these caps bound what many throwaway wallets together can make the operator and ENS admin
 * keys spend in a day. Set PLATFORM_DAILY_<KIND> (e.g. PLATFORM_DAILY_WARDEN=10) to change one; 0 turns it off.
 */

export type QuotaKind = "agent_account" | "desk_account" | "ens_claim" | "warden";

export const QUOTA_DEFAULTS: Record<QuotaKind, number> = { agent_account: 100, desk_account: 40, ens_claim: 20, warden: 10 };
const DAY_MS = 24 * 3_600_000;

db.exec(`
CREATE TABLE IF NOT EXISTS platform_spend (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  user_address TEXT NOT NULL,
  ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_platform_spend_kind_ts ON platform_spend (kind, ts);
`);

export class QuotaError extends Error {
  readonly status = 429 as const;
}

export function dailyLimit(kind: QuotaKind): number {
  const raw = process.env[`PLATFORM_DAILY_${kind.toUpperCase()}`];
  const n = raw === undefined || raw.trim() === "" ? NaN : Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : QUOTA_DEFAULTS[kind];
}

export const usedToday = (kind: QuotaKind, now = Date.now()) =>
  (db.prepare("SELECT COUNT(*) AS n FROM platform_spend WHERE kind = ? AND ts > ?").get(kind, now - DAY_MS) as { n: number }).n;

/** Takes one of today's `kind` setups for `user`, or throws QuotaError when today's are used up. */
export function takeQuota(kind: QuotaKind, user: string, now = Date.now()): void {
  const limit = dailyLimit(kind);
  if (usedToday(kind, now) >= limit) {
    throw new QuotaError(`the platform has paid for as many ${kind.replace("_", " ")} setups as it will today; try again tomorrow`);
  }
  db.prepare("INSERT INTO platform_spend (kind, user_address, ts) VALUES (?, ?, ?)").run(kind, user.toLowerCase(), now);
}

/** Gives back a setup that failed before it spent anything on chain. */
export function returnQuota(kind: QuotaKind, user: string) {
  db.prepare("DELETE FROM platform_spend WHERE id = (SELECT MAX(id) FROM platform_spend WHERE kind = ? AND user_address = ?)").run(kind, user.toLowerCase());
}
