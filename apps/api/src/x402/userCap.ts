import { type CapReservation, SpendCap, fromUnits } from "@autark/core";
import { Mutex } from "async-mutex";
import { ASSET_DECIMALS, config } from "../config.js";
import { db } from "../db.js";
import { dcaSpentSince } from "../dca/store.js";
import { spentSince } from "../registry/store.js";

/**
 * A signed-in user's own limits on their agent wallet. The platform's spend cap always applies; the user's daily limit
 * can only tighten it. Limits are read at every payment, so a change takes effect on the next one.
 */

export const DAY_MS = 24 * 3_600_000;

export interface UserLimits {
  /** Most the agent wallet may spend in any 24 hours; null = no limit of the user's own, 0 = spend nothing. */
  dailyLimit: bigint | null;
  /** Warn when the agent wallet holds less than this; null = no warning. */
  lowBalance: bigint | null;
}

export function getLimits(user: string): UserLimits {
  const row = db.prepare("SELECT daily_limit, low_balance FROM users WHERE address = ?").get(user.toLowerCase()) as
    | { daily_limit: string | null; low_balance: string | null }
    | undefined;
  return {
    dailyLimit: row?.daily_limit == null ? null : BigInt(row.daily_limit),
    lowBalance: row?.low_balance == null ? null : BigInt(row.low_balance),
  };
}

export function setLimits(user: string, limits: UserLimits) {
  db.prepare("INSERT OR IGNORE INTO users (address) VALUES (?)").run(user.toLowerCase());
  db.prepare("UPDATE users SET daily_limit = ?, low_balance = ? WHERE address = ?").run(
    limits.dailyLimit?.toString() ?? null,
    limits.lowBalance?.toString() ?? null,
    user.toLowerCase(),
  );
}

/**
 * HBAR the user's own CFO sent out of their wallet since `since` (buy, stake, top-up; unstake and sweep bring HBAR back).
 * A move counts once it started: a failed one may have sent transactions before it stopped.
 */
export function cfoSpentSince(since: string, user: string): bigint {
  try {
    const rows = db
      .prepare(
        `SELECT json_extract(action, '$.amount') AS amount FROM cfo_decisions
         WHERE firm = ? AND updated_at >= ? AND json_extract(action, '$.kind') IN ('buy', 'stake', 'top_up')
           AND (status IN ('executed', 'running') OR (status = 'failed' AND json_array_length(steps) > 0))`,
      )
      .all(user.toLowerCase(), since) as { amount: string | number | null }[];
    return rows.reduce((sum, r) => sum + (r.amount === null || r.amount === "all" ? 0n : BigInt(r.amount)), 0n);
  } catch {
    return 0n; // the CFO's table is made when its module loads; before that no CFO has moved anything
  }
}

/** What is left of the user's own daily limit (x402 payments, DCA buys and CFO moves together), or null with no limit. */
export function dailyRoom(user: string, wallet: string, now = Date.now()): bigint | null {
  const { dailyLimit } = getLimits(user);
  if (dailyLimit === null) return null;
  const since = new Date(now - DAY_MS).toISOString();
  const used = spentSince(since, wallet.toLowerCase()) + dcaSpentSince(since, wallet.toLowerCase()) + cfoSpentSince(since, user);
  return dailyLimit > used ? dailyLimit - used : 0n;
}

class UserSpendCap extends SpendCap {
  // Counts the last 24 hours and the payments in flight; it never refuses, the user's current limit is checked below.
  private day: SpendCap;
  private lock = new Mutex();

  constructor(
    private readonly user: string,
    wallet: string,
  ) {
    const spent = (since: string, buyer?: string) => spentSince(since, buyer);
    super(config.spendCap.limit, config.spendCap.windowMs, spent, wallet.toLowerCase(), ASSET_DECIMALS);
    // The user's own daily limit covers everything their wallet spends: payments, DCA buys and their CFO's moves.
    const all = (since: string, buyer?: string) => spentSince(since, buyer) + dcaSpentSince(since, buyer) + cfoSpentSince(since, user);
    this.day = new SpendCap(0n, DAY_MS, all, wallet.toLowerCase(), ASSET_DECIMALS);
  }

  override reserve(amount: bigint, now = Date.now()): Promise<CapReservation | null> {
    return this.lock.runExclusive(async () => {
      const { dailyLimit } = getLimits(this.user);
      if (dailyLimit !== null && this.day.used(now) + amount > dailyLimit) return null;
      const platform = await super.reserve(amount, now);
      if (!platform) return null;
      const today = (await this.day.reserve(amount, now))!;
      return {
        release: () => {
          platform.release();
          today.release();
        },
      };
    });
  }

  /** Whichever of the two limits leaves less room: it is the one a payment would run into. */
  override status(now = Date.now()) {
    const platform = super.status(now);
    const { dailyLimit } = getLimits(this.user);
    if (dailyLimit === null) return platform;
    const used = this.day.used(now);
    const remaining = dailyLimit > used ? dailyLimit - used : 0n;
    if (platform.enabled && BigInt(platform.remaining) < remaining) return platform;
    return {
      enabled: true,
      limit: dailyLimit.toString(),
      limitDisplay: fromUnits(dailyLimit, ASSET_DECIMALS),
      windowMinutes: DAY_MS / 60_000,
      used: used.toString(),
      usedDisplay: fromUnits(used, ASSET_DECIMALS),
      remaining: remaining.toString(),
      remainingDisplay: fromUnits(remaining, ASSET_DECIMALS),
    };
  }
}

export const capForUser = (user: string, wallet: string): SpendCap => new UserSpendCap(user, wallet);
