import type { AgentStatus } from "@autark/core";
import { ASSET, ASSET_SYMBOL, fromUnits } from "../config.js";
import { db } from "../db.js";

/** Listed tinybars for one Export Desk quote-pack before solvency markup. */
export const DESK_BASE_PRICE = 20_000n;
/** Max the desk may spend hiring suppliers for one job (city + fx + hindi). */
export const DESK_SUB_BUDGET = 15_000n;
/** Fallback typical COGS (city 2000 + fx 1000) when no live listings. */
export const DESK_TYPICAL_COGS = 3_000n;

/** Assumed jobs completed per hour when turning float into runway hours. */
export const JOBS_PER_HOUR = 1;
/** Raise price 20% when runway drops below this. */
export const RUNWAY_REPRICE_HOURS = 6;
/** Pause the desk when runway drops below this. */
export const RUNWAY_PAUSE_HOURS = 1;

export interface DeskState {
  status: AgentStatus;
  /** Multiplier applied to DESK_BASE_PRICE (100 = 1.0x, 120 = 1.2x). */
  priceBps: number;
  updatedAt: string;
  note: string;
}

const DEFAULT_STATE: DeskState = {
  status: "active",
  priceBps: 100,
  updatedAt: new Date(0).toISOString(),
  note: "",
};

db.exec(`
CREATE TABLE IF NOT EXISTS desk_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  status TEXT NOT NULL DEFAULT 'active',
  price_bps INTEGER NOT NULL DEFAULT 100,
  updated_at TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT ''
);
`);

// Child desks (spawned under their own names) keep their own state; the main desk keeps the original single row.
db.exec(`
CREATE TABLE IF NOT EXISTS desk_agent_state (
  agent TEXT PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'active',
  price_bps INTEGER NOT NULL DEFAULT 100,
  updated_at TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT ''
);
`);

const readRow = db.prepare("SELECT status, price_bps, updated_at, note FROM desk_state WHERE id = 1");
const readAgentRow = db.prepare("SELECT status, price_bps, updated_at, note FROM desk_agent_state WHERE agent = ?");
const writeAgentRow = db.prepare(
  `INSERT INTO desk_agent_state (agent, status, price_bps, updated_at, note) VALUES (@agent, @status, @priceBps, @updatedAt, @note)
   ON CONFLICT(agent) DO UPDATE SET status = excluded.status, price_bps = excluded.price_bps, updated_at = excluded.updated_at, note = excluded.note`,
);
const writeRow = db.prepare(
  `INSERT INTO desk_state (id, status, price_bps, updated_at, note) VALUES (1, @status, @priceBps, @updatedAt, @note)
   ON CONFLICT(id) DO UPDATE SET status = excluded.status, price_bps = excluded.price_bps, updated_at = excluded.updated_at, note = excluded.note`,
);

/** A desk's state. `agent` names a child desk; leave it out for the main desk. */
export function getDeskState(agent?: string): DeskState {
  const row = (agent ? readAgentRow.get(agent) : readRow.get()) as { status: AgentStatus; price_bps: number; updated_at: string; note: string } | undefined;
  if (!row) return { ...DEFAULT_STATE };
  return { status: row.status, priceBps: row.price_bps, updatedAt: row.updated_at, note: row.note };
}

/**
 * Called when a desk's price changes, with its agent name (undefined = the main desk) and the new price. The registry
 * listing must follow the price: buyers refuse a 402 that asks more than the listing, so a repriced desk whose listing
 * kept the old price would be refused by every buyer.
 */
type PriceListener = (agent: string | undefined, price: bigint) => void;
const priceListeners: PriceListener[] = [];
export function onDeskPriceChange(fn: PriceListener): () => void {
  priceListeners.push(fn);
  return () => {
    const i = priceListeners.indexOf(fn);
    if (i >= 0) priceListeners.splice(i, 1);
  };
}

export function setDeskState(partial: Partial<DeskState> & { note?: string }, agent?: string): DeskState {
  const cur = getDeskState(agent);
  const next: DeskState = {
    status: partial.status ?? cur.status,
    priceBps: partial.priceBps ?? cur.priceBps,
    updatedAt: new Date().toISOString(),
    note: partial.note ?? cur.note,
  };
  const row = { status: next.status, priceBps: next.priceBps, updatedAt: next.updatedAt, note: next.note };
  if (agent) writeAgentRow.run({ agent, ...row });
  else writeRow.run(row);
  if (next.priceBps !== cur.priceBps) {
    const price = (DESK_BASE_PRICE * BigInt(next.priceBps)) / 100n;
    for (const fn of priceListeners) {
      try {
        fn(agent, price);
      } catch {
        /* a listener's failure must not undo the state change */
      }
    }
  }
  return next;
}

/** Current charge for one desk job (base × priceBps / 100). */
export function deskPrice(agent?: string): bigint {
  const { priceBps } = getDeskState(agent);
  return (DESK_BASE_PRICE * BigInt(priceBps)) / 100n;
}

/**
 * Hours of float left if the desk keeps selling at JOBS_PER_HOUR.
 * runwayHours = (balance / typicalCost) / JOBS_PER_HOUR
 */
export function runwayHours(balance: bigint, typicalCost: bigint): number {
  if (typicalCost <= 0n) return Infinity;
  const jobsLeft = Number(balance / typicalCost);
  return jobsLeft / JOBS_PER_HOUR;
}

export interface SolvencyDecision {
  ok: boolean;
  reason?: string;
  status: AgentStatus;
  price: bigint;
  expectedCost: bigint | null;
  runwayHours: number;
  balance: bigint;
  marginUnits: bigint | null;
}

/**
 * Gate before the desk accepts work: refuse when paused/insolvent, or when expected COGS ≥ price.
 * Also applies reprice / pause rules from the current runway.
 */
export function evaluateSolvency(opts: {
  balance: bigint;
  /** Expected supplier spend for this job; null = cannot hire. */
  expectedCost: bigint | null;
  /** Cost of a typical (no-hindi) job for runway maths. */
  typicalCost?: bigint;
  /** When true, persist reprice/pause into desk_state. */
  apply?: boolean;
  /** A child desk's name; leave it out for the main desk. */
  agent?: string;
}): SolvencyDecision {
  const state = getDeskState(opts.agent);
  const typical = opts.typicalCost && opts.typicalCost > 0n ? opts.typicalCost : DESK_TYPICAL_COGS;
  const runway = runwayHours(opts.balance, typical);
  let status = state.status;
  let priceBps = state.priceBps;
  let note = state.note;

  if (status === "active") {
    if (runway < RUNWAY_PAUSE_HOURS) {
      status = "paused";
      note = `runway ${runway.toFixed(2)}h < ${RUNWAY_PAUSE_HOURS}h`;
    } else if (runway < RUNWAY_REPRICE_HOURS && priceBps < 120) {
      priceBps = 120;
      note = `runway ${runway.toFixed(2)}h < ${RUNWAY_REPRICE_HOURS}h → +20% price`;
    } else if (runway >= RUNWAY_REPRICE_HOURS && priceBps !== 100) {
      priceBps = 100;
      note = `runway recovered to ${runway.toFixed(2)}h → base price`;
    }
  }

  if (opts.apply && (status !== state.status || priceBps !== state.priceBps)) {
    setDeskState({ status, priceBps, note }, opts.agent);
  }

  const price = (DESK_BASE_PRICE * BigInt(priceBps)) / 100n;
  const expectedCost = opts.expectedCost;
  const marginUnits = expectedCost === null ? null : price - expectedCost;

  if (status === "paused" || status === "insolvent") {
    return {
      ok: false,
      reason: `desk is ${status}${note ? ` (${note})` : ""}`,
      status,
      price,
      expectedCost,
      runwayHours: runway,
      balance: opts.balance,
      marginUnits,
    };
  }

  if (expectedCost === null) {
    return {
      ok: false,
      reason: "no verified suppliers available for this quote-pack",
      status,
      price,
      expectedCost,
      runwayHours: runway,
      balance: opts.balance,
      marginUnits,
    };
  }

  if (expectedCost >= price) {
    return {
      ok: false,
      reason: `expected COGS ${fromUnits(expectedCost)} ${ASSET_SYMBOL} ≥ price ${fromUnits(price)} ${ASSET_SYMBOL}; refusing unprofitable job`,
      status,
      price,
      expectedCost,
      runwayHours: runway,
      balance: opts.balance,
      marginUnits,
    };
  }

  if (opts.balance < expectedCost) {
    return {
      ok: false,
      reason: `desk float ${fromUnits(opts.balance)} ${ASSET_SYMBOL} < expected COGS ${fromUnits(expectedCost)} ${ASSET_SYMBOL}`,
      status,
      price,
      expectedCost,
      runwayHours: runway,
      balance: opts.balance,
      marginUnits,
    };
  }

  return {
    ok: true,
    status,
    price,
    expectedCost,
    runwayHours: runway,
    balance: opts.balance,
    marginUnits,
  };
}

/** Recompute status after a completed (or failed) job and optionally mark insolvent. */
export function refreshAfterJob(balance: bigint, typicalCost: bigint = DESK_TYPICAL_COGS, agent?: string): DeskState {
  const typical = typicalCost > 0n ? typicalCost : DESK_TYPICAL_COGS;
  const runway = runwayHours(balance, typical);
  const cur = getDeskState(agent);
  const set = (p: Partial<DeskState>) => setDeskState(p, agent);

  if (balance < typical) {
    return set({ status: "insolvent", note: `balance ${fromUnits(balance)} < one job (${fromUnits(typical)} ${ASSET})` });
  }
  if (runway < RUNWAY_PAUSE_HOURS) {
    return set({ status: "paused", note: `runway ${runway.toFixed(2)}h` });
  }
  if (runway < RUNWAY_REPRICE_HOURS) {
    return set({
      status: "active",
      priceBps: Math.max(cur.priceBps, 120),
      note: `runway ${runway.toFixed(2)}h → holding ${Math.max(cur.priceBps, 120)}bps price`,
    });
  }
  // Runway is healthy again: reopen and drop any surge back to the base price.
  if (cur.status !== "active" || cur.priceBps !== 100) {
    return set({ status: "active", priceBps: 100, note: `runway recovered to ${runway.toFixed(2)}h` });
  }
  return cur;
}

/** Human-readable why the desk listing is unavailable, or undefined when open. */
export function deskPausedReason(): string | undefined {
  const state = getDeskState();
  if (state.status === "paused") return `paused${state.note ? `: ${state.note}` : ""}`;
  if (state.status === "insolvent") return `insolvent${state.note ? `: ${state.note}` : ""}`;
  return undefined;
}
