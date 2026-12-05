import type { AgentStatus, AutarkEvent } from "@autark/core";

/**
 * The CFO's pure decision model: no network, no clock, no database. Everything here is unit-tested; engine.ts feeds
 * it live data and carries out what it allows.
 *
 * Money is in tinybars (bigint) throughout; HBAR numbers appear only in text for people and the LLM.
 */

export const TINYBARS = 100_000_000n;
export const hbar = (tinybars: bigint): number => Number(tinybars) / 1e8;
export const tinybars = (hbarAmount: number): bigint => BigInt(Math.round(hbarAmount * 1e8));
export const fmt = (t: bigint) => `${hbar(t).toFixed(4)} HBAR`;

// ---------------------------------------------------------------------------------------------------------------------
// Forecast: an agent's runway from its own books on HCS.
// ---------------------------------------------------------------------------------------------------------------------

export interface AgentForecast {
  agent: string;
  accountId: string;
  balance: bigint;
  revenuePerHour: bigint;
  spendPerHour: bigint;
  /** Hours the balance lasts at the observed spend; Infinity when nothing was spent in the window. */
  runwayHours: number;
  /** What the agent itself last said about its health (its latest status event on HCS inside the window), if anything. */
  reportedStatus: AgentStatus | null;
  reportedRunwayHours: number | null;
  eventsInWindow: number;
  windowHours: number;
}

const SPEND_KINDS = new Set(["cogs", "inference"]);

export function forecastAgent(opts: {
  agent: string;
  accountId: string;
  balance: bigint;
  events: AutarkEvent[];
  nowMs: number;
  windowHours?: number;
}): AgentForecast {
  const windowHours = opts.windowHours ?? 24;
  const since = opts.nowMs - windowHours * 3_600_000;
  let revenue = 0n;
  let spend = 0n;
  let count = 0;
  let latestStatus: { ts: number; status: AgentStatus; runwayHours: number } | null = null;
  for (const e of opts.events) {
    if (e.agent !== opts.agent) continue;
    const ts = Date.parse(e.ts);
    if (!Number.isFinite(ts)) continue;
    if (e.kind === "status") {
      // Only a report from inside the window counts: an old "paused" says nothing about today.
      if (ts >= since && ts <= opts.nowMs && (!latestStatus || ts > latestStatus.ts)) latestStatus = { ts, status: e.status, runwayHours: e.runwayHours };
      continue;
    }
    if (ts < since || ts > opts.nowMs) continue;
    count++;
    const amount = safeBigInt(e.amountUnits);
    if (e.kind === "revenue") revenue += amount;
    else if (SPEND_KINDS.has(e.kind)) spend += amount;
  }
  const hours = BigInt(windowHours);
  const spendPerHour = spend / hours;
  const ownRunway = spendPerHour > 0n ? Number(opts.balance) / Number(spendPerHour) : Infinity;
  // The agent's own number is a second opinion; the CFO plans on the more cautious of the two.
  const reported = latestStatus && Number.isFinite(latestStatus.runwayHours) ? latestStatus.runwayHours : null;
  return {
    agent: opts.agent,
    accountId: opts.accountId,
    balance: opts.balance,
    revenuePerHour: revenue / hours,
    spendPerHour,
    runwayHours: reported !== null ? Math.min(ownRunway, reported) : ownRunway,
    reportedStatus: latestStatus?.status ?? null,
    reportedRunwayHours: reported,
    eventsInWindow: count,
    windowHours,
  };
}

const safeBigInt = (v: string) => {
  try {
    return BigInt(v);
  } catch {
    return 0n;
  }
};

/** Tinybars to bring an agent back to the target runway; 0 when it does not need any. */
export function topUpNeed(f: AgentForecast, p: Pick<Policy, "minRunwayHours" | "targetRunwayHours" | "minTopUp">): bigint {
  const distressed = f.reportedStatus === "paused" || f.reportedStatus === "insolvent";
  if (!distressed && f.runwayHours >= p.minRunwayHours) return 0n;
  const target = f.spendPerHour > 0n ? f.spendPerHour * BigInt(Math.ceil(p.targetRunwayHours)) : 0n;
  const gap = target - f.balance;
  return gap > p.minTopUp ? gap : p.minTopUp;
}

// ---------------------------------------------------------------------------------------------------------------------
// Market and venue health: the circuit breaker.
// ---------------------------------------------------------------------------------------------------------------------

export interface MarketSnapshot {
  ts: string;
  /** HBAR/USD from two independent sources: the Hedera network's own exchange rate, and SaucerSwap's API. */
  hbarUsd: { network: number | null; saucer: number | null };
  /** HBAR per SAUCE from two independent on-chain pools: SaucerSwap V2 (where the CFO trades) and V1. */
  hbarPerSauce: { v2: number | null; v1: number | null };
  /** SAUCE one xSAUCE is worth at the Mothership. It only ever rises; a fall means the vault lost SAUCE. */
  xsauceRatio: number | null;
  stakingApyPct: number | null;
  bonzo: {
    paused: boolean;
    active: boolean;
    frozen: boolean;
    oracleOk: boolean;
    preflightOk: boolean;
    preflightReason: string | null;
    liquidity: bigint;
  } | null;
  /** Set when a drill altered this snapshot; every decision made on it says so. */
  drill: string | null;
}

export type HealthState = "ok" | "degraded" | "unsafe";
export interface VenueHealth {
  venue: "xsauce" | "bonzo";
  state: HealthState;
  reasons: string[];
}

export const deviationPct = (a: number, b: number) => (Math.abs(a - b) / Math.min(a, b)) * 100;

export interface BreakerLimits {
  /** HBAR/USD: the network rate and SaucerSwap's may differ by at most this much. */
  maxDeviationPct: number;
  /** SAUCE: the V2 and V1 pools may differ by at most this much (testnet pools sit ~13% apart unarbitraged). */
  maxPoolGapPct: number;
  /** SAUCE: the V2 price may move at most this much between two looks. */
  maxJumpPct: number;
}

/**
 * xSAUCE is safe to enter only when price sources agree, the pool has not jumped, and the vault's ratio has not
 * fallen. "unsafe" makes the CFO leave; "degraded" (data missing) blocks new money but does not force an exit.
 */
export function assessXsauce(s: MarketSnapshot, last: { ratio: number | null; v2: number | null }, limits: BreakerLimits): VenueHealth {
  const reasons: string[] = [];
  let state: HealthState = "ok";
  const worsen = (to: HealthState, why: string) => {
    reasons.push(why);
    if (to === "unsafe" || (to === "degraded" && state === "ok")) state = to;
  };

  const { network, saucer } = s.hbarUsd;
  if (network === null || saucer === null) worsen("degraded", "HBAR/USD: a price source is unavailable");
  else {
    const d = deviationPct(network, saucer);
    if (d > limits.maxDeviationPct) worsen("unsafe", `HBAR/USD sources disagree by ${d.toFixed(2)}% (network ${network.toFixed(5)}, SaucerSwap ${saucer.toFixed(5)})`);
  }

  const { v2, v1 } = s.hbarPerSauce;
  if (v2 === null || v1 === null) worsen("degraded", "SAUCE price: a pool is unreadable");
  else {
    const gap = deviationPct(v2, v1);
    if (gap > limits.maxPoolGapPct) worsen("unsafe", `SAUCE pools disagree by ${gap.toFixed(2)}% (V2 ${v2.toFixed(5)}, V1 ${v1.toFixed(5)} HBAR): the pool may be manipulated`);
  }
  if (v2 !== null && last.v2 !== null) {
    const jump = deviationPct(v2, last.v2);
    if (jump > limits.maxJumpPct) worsen("unsafe", `SAUCE V2 price moved ${jump.toFixed(2)}% since the last look (${last.v2.toFixed(5)} → ${v2.toFixed(5)} HBAR)`);
  }

  if (s.xsauceRatio === null) worsen("degraded", "xSAUCE ratio unreadable");
  else if (last.ratio !== null && s.xsauceRatio < last.ratio * (1 - 1e-9)) {
    worsen("unsafe", `xSAUCE ratio fell from ${last.ratio} to ${s.xsauceRatio}: the vault lost SAUCE`);
  }
  if (reasons.length === 0) reasons.push("prices agree, the pool is steady, and the xSAUCE ratio has not fallen");
  return { venue: "xsauce", state, reasons };
}

/** Bonzo is only usable when the pool is live, its oracle answers, and a simulated deposit goes through. */
export function assessBonzo(s: MarketSnapshot): VenueHealth {
  const b = s.bonzo;
  if (!b) return { venue: "bonzo", state: "degraded", reasons: ["Bonzo unreadable"] };
  const reasons: string[] = [];
  if (b.paused) reasons.push("pool paused");
  if (!b.active || b.frozen) reasons.push("WHBAR reserve inactive or frozen");
  if (!b.oracleOk) reasons.push("price oracle does not answer");
  if (!b.preflightOk) reasons.push(`simulated deposit refused: ${b.preflightReason ?? "unknown"}`);
  return reasons.length ? { venue: "bonzo", state: "unsafe", reasons } : { venue: "bonzo", state: "ok", reasons: ["live, oracle answers, deposit simulates"] };
}

// ---------------------------------------------------------------------------------------------------------------------
// Actions and guardrails.
// ---------------------------------------------------------------------------------------------------------------------

export type Action =
  | { kind: "hold" }
  | { kind: "stake"; amount: bigint }
  | { kind: "buy"; amount: bigint }
  | { kind: "unstake"; amount: bigint | "all" }
  | { kind: "top_up"; agent: string; amount: bigint }
  | { kind: "sweep"; agent: string; amount: bigint };

export const ACTION_KINDS = ["hold", "buy", "stake", "unstake", "top_up", "sweep"] as const;

export interface Policy {
  maxMove: bigint;
  approveAbove: bigint;
  gasReserve: bigint;
  minRunwayHours: number;
  targetRunwayHours: number;
  minTopUp: bigint;
  /** Smallest stake worth making. */
  minStake: bigint;
  cooldownMs: number;
  /** Network fee of one contract call; a stake or an unstake is two. */
  gasPerCall: bigint;
  /** Refuse a stake whose expected yield over horizonDays does not cover the round trip's fees. */
  requireBreakEven: boolean;
  horizonDays: number;
  /** Sweeping an agent's surplus into the reserve; off until both sides agree on the rule. */
  sweepEnabled: boolean;
  /** An agent never drops below this through a sweep. */
  agentFloor: bigint;
  maxSlippageBps: number;
  /** Smart DCA: buying SAUCE with idle HBAR in small, timed pieces. Absent while it is off. */
  dca?: { maxBuy: bigint; dailyBudget: bigint };
}

/** One look at the SAUCE price, kept so a buy can be sized against recent history. */
export interface PriceSample {
  ts: number;
  price: number;
}

export interface DcaSignal {
  /** Earlier looks the comparison rests on. */
  samples: number;
  /** Today's price against their average: negative is cheaper than usual. */
  vsAveragePct: number | null;
  /** Typical move between two looks. */
  volatilityPct: number | null;
  boughtToday: bigint;
}

export const DCA_MIN_SAMPLES = 3;
/** How far from its average the price must be to count as cheap or dear, and how large a typical move counts as choppy. */
export const DCA_BAND_PCT = 2;
export const DCA_CHOPPY_PCT = 5;

export function dcaSignal(history: PriceSample[], price: number | null, boughtToday: bigint): DcaSignal {
  const past = history.map((s) => s.price).filter((x) => x > 0);
  if (price === null || price <= 0 || !past.length) return { samples: past.length, vsAveragePct: null, volatilityPct: null, boughtToday };
  const avg = past.reduce((a, b) => a + b, 0) / past.length;
  const series = [...past, price];
  const moves = series.slice(1).map((x, i) => (x / series[i] - 1) * 100);
  const volatility = Math.sqrt(moves.reduce((a, m) => a + m * m, 0) / moves.length);
  return { samples: past.length, vsAveragePct: (price / avg - 1) * 100, volatilityPct: volatility, boughtToday };
}

/**
 * The rule version of smart DCA: wait when SAUCE is dearer than usual, buy the full size when it is cheaper, half
 * otherwise, and halve again in a choppy market. Returns the amount (0 = wait) and why.
 */
export function dcaRule(book: Book, p: Policy): { amount: bigint; reason: string } | null {
  const s = book.dca;
  if (!p.dca || !s) return null;
  const wait = (reason: string) => ({ amount: 0n, reason: `DCA waits: ${reason}` });
  if (s.samples < DCA_MIN_SAMPLES || s.vsAveragePct === null) return wait(`only ${s.samples} of ${DCA_MIN_SAMPLES} earlier price looks`);
  const vs = `SAUCE is ${Math.abs(s.vsAveragePct).toFixed(2)}% ${s.vsAveragePct < 0 ? "below" : "above"} its recent average`;
  if (s.vsAveragePct > DCA_BAND_PCT) return wait(vs);
  let amount = s.vsAveragePct < -DCA_BAND_PCT ? p.dca.maxBuy : p.dca.maxBuy / 2n;
  const choppy = (s.volatilityPct ?? 0) > DCA_CHOPPY_PCT;
  if (choppy) amount /= 2n;
  const left = p.dca.dailyBudget - s.boughtToday;
  const idle = book.cfoHbar - p.gasReserve - p.gasPerCall;
  for (const cap of [left, idle, p.maxMove]) if (amount > cap) amount = cap;
  if (amount <= 0n) return wait(left <= 0n ? "today's budget is spent" : "no HBAR is idle above the reserve");
  return { amount, reason: `DCA buys ${fmt(amount)} of SAUCE: ${vs}${choppy ? `, in a choppy market (${s.volatilityPct!.toFixed(1)}% a look), so half size` : ""}` };
}

export interface Book {
  /** The CFO's own liquid HBAR. */
  cfoHbar: bigint;
  /** What its xSAUCE is worth in HBAR right now. */
  stakedHbar: bigint;
  agents: AgentForecast[];
  dca?: DcaSignal;
}

export interface Verdict {
  allowed: boolean;
  needsApproval: boolean;
  /** An exit forced by the circuit breaker: it skips the cooldown and the approval wait. */
  emergency: boolean;
  reasons: string[];
}

export function roundTripCost(p: Policy): bigint {
  return p.gasPerCall * 4n;
}

/** Expected xSAUCE yield on `amount` over the policy horizon, in tinybars. */
export function expectedYield(amount: bigint, apyPct: number | null, p: Policy): bigint {
  if (apyPct === null || apyPct <= 0) return 0n;
  return BigInt(Math.floor(Number(amount) * (apyPct / 100) * (p.horizonDays / 365)));
}

export function checkAction(
  a: Action,
  ctx: { book: Book; policy: Policy; xsauce: VenueHealth; apyPct: number | null; nowMs: number; lastMoveMs: number | null },
): Verdict {
  const { book, policy: p } = ctx;
  const reasons: string[] = [];
  const v = (allowed: boolean, extra: Partial<Verdict> = {}): Verdict => ({ allowed, needsApproval: false, emergency: false, reasons, ...extra });
  if (a.kind === "hold") return v(true, { reasons: ["nothing moves"] });

  const emergency = a.kind === "unstake" && ctx.xsauce.state === "unsafe";
  const amount = a.kind === "unstake" && a.amount === "all" ? book.stakedHbar : (a.amount as bigint);
  if (amount <= 0n) return v(false, { reasons: ["amount must be positive"] });

  if (!emergency && amount > p.maxMove) reasons.push(`${fmt(amount)} is above the per-move limit of ${fmt(p.maxMove)}`);
  if (!emergency && ctx.lastMoveMs !== null && ctx.nowMs - ctx.lastMoveMs < p.cooldownMs) {
    const distressedTopUp = a.kind === "top_up" && book.agents.some((f) => f.agent === a.agent && (f.reportedStatus === "paused" || f.reportedStatus === "insolvent"));
    if (!distressedTopUp) reasons.push(`cooldown: last move was ${Math.round((ctx.nowMs - ctx.lastMoveMs) / 60_000)} min ago (minimum ${Math.round(p.cooldownMs / 60_000)})`);
  }

  switch (a.kind) {
    case "buy": {
      if (!p.dca || !book.dca) {
        reasons.push("smart DCA is off (CFO_DCA=1 turns it on)");
        break;
      }
      if (ctx.xsauce.state !== "ok") reasons.push(`SAUCE prices are ${ctx.xsauce.state}: ${ctx.xsauce.reasons.join("; ")}`);
      if (book.dca.samples < DCA_MIN_SAMPLES) reasons.push(`only ${book.dca.samples} of ${DCA_MIN_SAMPLES} earlier price looks to judge the price by`);
      if (amount > p.dca.maxBuy) reasons.push(`${fmt(amount)} is above the per-buy limit of ${fmt(p.dca.maxBuy)}`);
      if (book.dca.boughtToday + amount > p.dca.dailyBudget) reasons.push(`${fmt(book.dca.boughtToday)} bought in 24 h; this would pass the ${fmt(p.dca.dailyBudget)} daily budget`);
      const needy = book.agents.find((f) => topUpNeed(f, p) > 0n);
      if (needy) reasons.push(`${needy.agent} needs money first`);
      const after = book.cfoHbar - amount - p.gasPerCall;
      if (after < p.gasReserve) reasons.push(`would leave ${fmt(after)} liquid, under the ${fmt(p.gasReserve)} reserve`);
      break;
    }
    case "stake": {
      if (ctx.xsauce.state !== "ok") reasons.push(`xSAUCE is ${ctx.xsauce.state}: ${ctx.xsauce.reasons.join("; ")}`);
      if (amount < p.minStake) reasons.push(`${fmt(amount)} is below the minimum stake of ${fmt(p.minStake)}`);
      const after = book.cfoHbar - amount - p.gasPerCall * 2n;
      if (after < p.gasReserve) reasons.push(`would leave ${fmt(after)} liquid, under the ${fmt(p.gasReserve)} reserve`);
      if (p.requireBreakEven) {
        const y = expectedYield(amount, ctx.apyPct, p);
        const cost = roundTripCost(p);
        if (y < cost) reasons.push(`expected yield ${fmt(y)} over ${p.horizonDays} days does not cover ${fmt(cost)} of round-trip fees`);
      }
      break;
    }
    case "unstake":
      if (book.stakedHbar <= 0n) reasons.push("nothing is staked");
      break;
    case "top_up": {
      const f = book.agents.find((x) => x.agent === a.agent);
      if (!f) reasons.push(`unknown agent ${a.agent}`);
      if (book.cfoHbar - amount < p.gasReserve) reasons.push(`would leave the CFO under its ${fmt(p.gasReserve)} reserve; unstake first`);
      break;
    }
    case "sweep": {
      const f = book.agents.find((x) => x.agent === a.agent);
      if (!p.sweepEnabled) reasons.push("sweeping is off (CFO_SWEEP=1 turns it on)");
      if (!f) reasons.push(`unknown agent ${a.agent}`);
      else if (f.balance - amount < p.agentFloor) reasons.push(`would leave ${a.agent} under its ${fmt(p.agentFloor)} floor`);
      break;
    }
  }
  if (reasons.length) return v(false, { emergency });
  if (emergency) return v(true, { emergency: true, reasons: ["circuit breaker: leaving xSAUCE now"] });
  if (amount > p.approveAbove) return v(true, { needsApproval: true, reasons: [`${fmt(amount)} is above ${fmt(p.approveAbove)}: waits for a human`] });
  return v(true, { reasons: ["within limits"] });
}

// ---------------------------------------------------------------------------------------------------------------------
// The rule baseline: what a careful treasurer would do. The LLM sees it as a suggestion; the circuit breaker's exit
// never waits for the LLM.
// ---------------------------------------------------------------------------------------------------------------------

export interface Proposal {
  action: Action;
  reason: string;
}

export function ruleDecision(ctx: { book: Book; policy: Policy; xsauce: VenueHealth; apyPct: number | null }): Proposal {
  const { book, policy: p } = ctx;
  if (ctx.xsauce.state === "unsafe" && book.stakedHbar > 0n) {
    return { action: { kind: "unstake", amount: "all" }, reason: `circuit breaker: ${ctx.xsauce.reasons.join("; ")}` };
  }
  for (const f of book.agents) {
    const need = topUpNeed(f, p);
    if (need <= 0n) continue;
    const amount = need > p.maxMove ? p.maxMove : need;
    const why = f.reportedStatus === "paused" || f.reportedStatus === "insolvent" ? `${f.agent} reports ${f.reportedStatus}` : `${f.agent} has ${f.runwayHours.toFixed(1)} h of runway (minimum ${p.minRunwayHours})`;
    if (book.cfoHbar - amount >= p.gasReserve) return { action: { kind: "top_up", agent: f.agent, amount }, reason: `${why}; top it up by ${fmt(amount)}` };
    if (book.stakedHbar > 0n) {
      const pull = amount > book.stakedHbar ? "all" : amount + p.gasPerCall * 2n;
      return { action: { kind: "unstake", amount: pull }, reason: `${why}, but the reserve is short; bring money back from xSAUCE first` };
    }
    return { action: { kind: "hold" }, reason: `${why}, and the CFO has nothing left to send` };
  }
  if (p.sweepEnabled) {
    for (const f of book.agents) {
      const keep = f.spendPerHour * BigInt(Math.ceil(p.targetRunwayHours * 2));
      const floor = keep > p.agentFloor ? keep : p.agentFloor;
      const surplus = f.balance - floor;
      if (surplus >= TINYBARS) {
        const amount = surplus > p.maxMove ? p.maxMove : surplus;
        return { action: { kind: "sweep", agent: f.agent, amount }, reason: `${f.agent} holds ${fmt(surplus)} beyond twice its target runway; move it to the reserve` };
      }
    }
  }
  const dca = ctx.xsauce.state === "ok" ? dcaRule(book, p) : null;
  if (dca && dca.amount > 0n) return { action: { kind: "buy", amount: dca.amount }, reason: dca.reason };
  const idle = book.cfoHbar - p.gasReserve - p.gasPerCall * 2n;
  if (idle >= p.minStake && ctx.xsauce.state === "ok") {
    const amount = idle > p.maxMove ? p.maxMove : idle;
    const y = expectedYield(amount, ctx.apyPct, p);
    const cost = roundTripCost(p);
    if (y >= cost || !p.requireBreakEven) {
      return { action: { kind: "stake", amount }, reason: `${fmt(idle)} is idle; xSAUCE pays ${ctx.apyPct ?? "?"}% (expected ${fmt(y)} over ${p.horizonDays} days against ${fmt(cost)} of fees)` };
    }
    return { action: { kind: "hold" }, reason: `${fmt(idle)} is idle, but ${ctx.apyPct ?? "?"}% on it earns ${fmt(y)} over ${p.horizonDays} days, less than the ${fmt(cost)} a round trip costs${dca ? `. ${dca.reason}` : ""}` };
  }
  if (ctx.xsauce.state !== "ok") return { action: { kind: "hold" }, reason: `xSAUCE is ${ctx.xsauce.state}: ${ctx.xsauce.reasons.join("; ")}` };
  return { action: { kind: "hold" }, reason: dca ? `every agent has runway. ${dca.reason}` : "every agent has runway and nothing idle is worth staking" };
}

export function describe(a: Action): string {
  switch (a.kind) {
    case "hold":
      return "hold";
    case "buy":
      return `buy ${fmt(a.amount)} of SAUCE`;
    case "stake":
      return `stake ${fmt(a.amount)} into xSAUCE`;
    case "unstake":
      return a.amount === "all" ? "unstake everything from xSAUCE" : `unstake ${fmt(a.amount)} from xSAUCE`;
    case "top_up":
      return `top up ${a.agent} by ${fmt(a.amount)}`;
    case "sweep":
      return `sweep ${fmt(a.amount)} from ${a.agent}`;
  }
}

/** JSON-safe form of an action (bigints as strings). */
export function actionJson(a: Action): Record<string, unknown> {
  return Object.fromEntries(Object.entries(a).map(([k, v]) => [k, typeof v === "bigint" ? v.toString() : v]));
}

export function actionFromJson(j: any): Action {
  const big = (v: unknown) => BigInt(String(v));
  switch (j?.kind) {
    case "buy":
      return { kind: "buy", amount: big(j.amount) };
    case "stake":
      return { kind: "stake", amount: big(j.amount) };
    case "unstake":
      return { kind: "unstake", amount: j.amount === "all" ? "all" : big(j.amount) };
    case "top_up":
      return { kind: "top_up", agent: String(j.agent), amount: big(j.amount) };
    case "sweep":
      return { kind: "sweep", agent: String(j.agent), amount: big(j.amount) };
    default:
      return { kind: "hold" };
  }
}
