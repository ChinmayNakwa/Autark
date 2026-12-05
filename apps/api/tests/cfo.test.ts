import type { AutarkEvent } from "@autark/core";
import { describe, expect, it } from "vitest";
import { llmDecision, parseReply, type BrainInput } from "../src/cfo/brain.js";
import { applyDrill, isStale, oneWaitingAtATime } from "../src/cfo/engine.js";
import { parseTopicMessage, readLedger } from "../src/cfo/ledger.js";
import {
  assessBonzo,
  assessXsauce,
  checkAction,
  dcaRule,
  dcaSignal,
  forecastAgent,
  ruleDecision,
  tinybars,
  topUpNeed,
  type AgentForecast,
  type Book,
  type MarketSnapshot,
  type Policy,
  type VenueHealth,
} from "../src/cfo/model.js";
import { snapshotFromPulse } from "../src/cfo/pulse.js";
import { auditMessage, boughtSince, failInterrupted, priceHistory, recordPrice, getDecision, insertDecision, lastMoveMs, pendingDecisions, updateDecision } from "../src/cfo/store.js";
import { config } from "../src/config.js";

const NOW = Date.parse("2026-12-05T12:00:00Z");
const DESK = "brief.autark.eth";
const H = 3_600_000;

const policy = (p: Partial<Policy> = {}): Policy => ({
  maxMove: tinybars(5),
  approveAbove: tinybars(2),
  gasReserve: tinybars(3),
  minRunwayHours: 6,
  targetRunwayHours: 12,
  minTopUp: tinybars(1),
  minStake: tinybars(1),
  cooldownMs: 5 * 60_000,
  gasPerCall: tinybars(1.3),
  requireBreakEven: true,
  horizonDays: 30,
  sweepEnabled: false,
  agentFloor: tinybars(10),
  maxSlippageBps: 300,
  ...p,
});

const market = (m: Partial<MarketSnapshot> = {}): MarketSnapshot => ({
  ts: new Date(NOW).toISOString(),
  hbarUsd: { network: 0.0448, saucer: 0.0445 },
  hbarPerSauce: { v2: 0.0203, v1: 0.0179 },
  xsauceRatio: 1.003,
  stakingApyPct: 1.68,
  bonzo: { paused: false, active: true, frozen: false, oracleOk: true, preflightOk: true, preflightReason: null, liquidity: 0n },
  drill: null,
  ...m,
});

const LIMITS = { maxDeviationPct: 5, maxPoolGapPct: 20, maxJumpPct: 10 };
const OK: VenueHealth = { venue: "xsauce", state: "ok", reasons: ["fine"] };
const UNSAFE: VenueHealth = { venue: "xsauce", state: "unsafe", reasons: ["pool pushed"] };

const forecast = (f: Partial<AgentForecast> = {}): AgentForecast => ({
  agent: DESK,
  accountId: "0.0.11710368",
  balance: tinybars(13),
  revenuePerHour: 0n,
  spendPerHour: 0n,
  runwayHours: Infinity,
  reportedStatus: "active",
  reportedRunwayHours: null,
  eventsInWindow: 0,
  windowHours: 24,
  ...f,
});

const book = (b: Partial<Book> = {}): Book => ({ cfoHbar: tinybars(70), stakedHbar: 0n, agents: [forecast()], ...b });

const ledger = (kind: string, amount: string, hoursAgo: number, agent = DESK): AutarkEvent =>
  ({ v: 1, ts: new Date(NOW - hoursAgo * H).toISOString(), agent, kind, amountUnits: amount, asset: "0.0.0", counterparty: "x", txId: "t", jobId: "j" }) as AutarkEvent;
const status = (s: "active" | "paused" | "insolvent", runway: number, hoursAgo: number): AutarkEvent =>
  ({ v: 1, ts: new Date(NOW - hoursAgo * H).toISOString(), agent: DESK, kind: "status", status: s, runwayHours: runway, balanceUnits: "1" }) as AutarkEvent;

describe("forecastAgent", () => {
  it("turns the window's spending into a runway", () => {
    const f = forecastAgent({
      agent: DESK,
      accountId: "0.0.1",
      balance: 24_000n,
      events: [ledger("cogs", "1000", 1), ledger("inference", "1400", 2), ledger("revenue", "4800", 3), ledger("cogs", "999999", 30), ledger("cogs", "5", 1, "other.eth")],
      nowMs: NOW,
    });
    expect(f.spendPerHour).toBe(100n); // 2400 over 24 h; the 30 h old one and the other agent's do not count
    expect(f.revenuePerHour).toBe(200n);
    expect(f.runwayHours).toBe(240);
    expect(f.eventsInWindow).toBe(3);
  });

  it("is unlimited when nothing was spent, and takes the more cautious of its own and the agent's runway", () => {
    expect(forecastAgent({ agent: DESK, accountId: "a", balance: 1n, events: [], nowMs: NOW }).runwayHours).toBe(Infinity);
    const f = forecastAgent({ agent: DESK, accountId: "a", balance: 24_000n, events: [ledger("cogs", "2400", 1), status("active", 5, 1)], nowMs: NOW });
    expect(f.runwayHours).toBe(5);
    expect(f.reportedStatus).toBe("active");
  });

  it("ignores a status report from before the window", () => {
    const f = forecastAgent({ agent: DESK, accountId: "a", balance: 1n, events: [status("paused", 0, 48)], nowMs: NOW });
    expect(f.reportedStatus).toBeNull();
    expect(f.runwayHours).toBe(Infinity);
  });
});

describe("topUpNeed", () => {
  const p = policy();
  it("is zero for a healthy agent", () => expect(topUpNeed(forecast({ runwayHours: 100 }), p)).toBe(0n));
  it("fills the gap to the target runway, at least the minimum top-up", () => {
    expect(topUpNeed(forecast({ runwayHours: 2, spendPerHour: tinybars(1), balance: tinybars(2) }), p)).toBe(tinybars(10));
    expect(topUpNeed(forecast({ runwayHours: 2, spendPerHour: 100n, balance: 200n }), p)).toBe(tinybars(1));
  });
  it("tops up an agent that says it is paused, whatever the runway", () => {
    expect(topUpNeed(forecast({ reportedStatus: "paused" }), p)).toBe(tinybars(1));
  });
});

describe("circuit breaker (assessXsauce)", () => {
  const none = { ratio: null, v2: null };
  it("is ok when prices agree and nothing moved", () => {
    expect(assessXsauce(market(), { ratio: 1.003, v2: 0.0203 }, LIMITS).state).toBe("ok");
  });
  it("trips when the two HBAR/USD sources disagree", () => {
    const h = assessXsauce(market({ hbarUsd: { network: 0.0448, saucer: 0.0358 } }), none, LIMITS);
    expect(h.state).toBe("unsafe");
    expect(h.reasons[0]).toMatch(/HBAR\/USD sources disagree/);
  });
  it("trips when the V1 and V2 pools are too far apart", () => {
    expect(assessXsauce(market({ hbarPerSauce: { v2: 0.03, v1: 0.0179 } }), none, LIMITS).reasons.join()).toMatch(/pools disagree/);
  });
  it("trips when the V2 price jumps between two looks", () => {
    const h = assessXsauce(market({ hbarPerSauce: { v2: 0.0203, v1: 0.0203 } }), { ratio: null, v2: 0.018 }, LIMITS);
    expect(h.state).toBe("unsafe");
    expect(h.reasons.join()).toMatch(/moved .*% since the last look/);
  });
  it("trips when the xSAUCE ratio falls (the vault lost SAUCE)", () => {
    expect(assessXsauce(market({ xsauceRatio: 1.0 }), { ratio: 1.003, v2: null }, LIMITS).reasons.join()).toMatch(/ratio fell/);
  });
  it("is degraded, not unsafe, when a source is missing", () => {
    expect(assessXsauce(market({ hbarUsd: { network: null, saucer: 0.0445 } }), none, LIMITS).state).toBe("degraded");
  });
});

describe("assessBonzo", () => {
  it("is unsafe when the simulated deposit is refused or the oracle is silent", () => {
    const b = market().bonzo!;
    const h = assessBonzo(market({ bonzo: { ...b, oracleOk: false, preflightOk: false, preflightReason: "CALLER_NOT_AUTHORIZED" } }));
    expect(h.state).toBe("unsafe");
    expect(h.reasons).toEqual(["price oracle does not answer", "simulated deposit refused: CALLER_NOT_AUTHORIZED"]);
    expect(assessBonzo(market()).state).toBe("ok");
  });
});

describe("guardrails (checkAction)", () => {
  const ctx = (c: Partial<Parameters<typeof checkAction>[1]> = {}) => ({
    book: book(),
    policy: policy({ requireBreakEven: false }),
    xsauce: OK,
    apyPct: 1.68,
    nowMs: NOW,
    lastMoveMs: null,
    ...c,
  });

  it("lets a hold through", () => expect(checkAction({ kind: "hold" }, ctx()).allowed).toBe(true));

  it("refuses a move above the per-move limit", () => {
    const v = checkAction({ kind: "stake", amount: tinybars(8) }, ctx());
    expect(v.allowed).toBe(false);
    expect(v.reasons[0]).toMatch(/above the per-move limit/);
  });

  it("sends a move above the approval line to a person", () => {
    const v = checkAction({ kind: "stake", amount: tinybars(3) }, ctx());
    expect(v).toMatchObject({ allowed: true, needsApproval: true });
    expect(checkAction({ kind: "stake", amount: tinybars(1.5) }, ctx())).toMatchObject({ allowed: true, needsApproval: false });
  });

  it("refuses a stake whose yield does not cover the round trip's fees", () => {
    const v = checkAction({ kind: "stake", amount: tinybars(2) }, ctx({ policy: policy() }));
    expect(v.allowed).toBe(false);
    expect(v.reasons.join()).toMatch(/does not cover .* round-trip fees/);
  });

  it("refuses to stake into a venue that is not ok", () => {
    expect(checkAction({ kind: "stake", amount: tinybars(1.5) }, ctx({ xsauce: { ...OK, state: "degraded" } })).allowed).toBe(false);
  });

  it("keeps the gas reserve", () => {
    const v = checkAction({ kind: "stake", amount: tinybars(1.5) }, ctx({ book: book({ cfoHbar: tinybars(5) }) }));
    expect(v.reasons.join()).toMatch(/under the 3.0000 HBAR reserve/);
  });

  it("holds the cooldown, except for a distressed agent's top-up", () => {
    const recent = { lastMoveMs: NOW - 60_000 };
    expect(checkAction({ kind: "top_up", agent: DESK, amount: tinybars(1) }, ctx(recent)).reasons.join()).toMatch(/cooldown/);
    const distressed = ctx({ ...recent, book: book({ agents: [forecast({ reportedStatus: "insolvent" })] }) });
    expect(checkAction({ kind: "top_up", agent: DESK, amount: tinybars(1) }, distressed).allowed).toBe(true);
  });

  it("lets a circuit-breaker exit skip the size limit, the cooldown and the approval", () => {
    const v = checkAction({ kind: "unstake", amount: "all" }, ctx({ xsauce: UNSAFE, lastMoveMs: NOW - 1000, book: book({ stakedHbar: tinybars(9) }) }));
    expect(v).toMatchObject({ allowed: true, needsApproval: false, emergency: true });
  });

  it("refuses an unstake with nothing staked, a sweep while sweeping is off, and an unknown agent", () => {
    expect(checkAction({ kind: "unstake", amount: "all" }, ctx()).allowed).toBe(false);
    expect(checkAction({ kind: "unstake", amount: tinybars(1) }, ctx()).reasons.join()).toMatch(/nothing is staked/);
    expect(checkAction({ kind: "sweep", agent: DESK, amount: tinybars(1) }, ctx()).reasons.join()).toMatch(/sweeping is off/);
    expect(checkAction({ kind: "top_up", agent: "nobody.eth", amount: tinybars(1) }, ctx()).reasons.join()).toMatch(/unknown agent/);
  });

  it("never sweeps an agent under its floor", () => {
    const v = checkAction({ kind: "sweep", agent: DESK, amount: tinybars(4) }, ctx({ policy: policy({ sweepEnabled: true }) }));
    expect(v.reasons.join()).toMatch(/under its 10.0000 HBAR floor/);
  });
});

describe("ruleDecision", () => {
  it("leaves xSAUCE when the breaker trips and something is staked", () => {
    const p = ruleDecision({ book: book({ stakedHbar: tinybars(3) }), policy: policy(), xsauce: UNSAFE, apyPct: 1.68 });
    expect(p.action).toEqual({ kind: "unstake", amount: "all" });
    expect(p.reason).toMatch(/^circuit breaker/);
  });

  it("tops up an agent short of runway before anything else", () => {
    const p = ruleDecision({ book: book({ agents: [forecast({ runwayHours: 2, spendPerHour: tinybars(0.5), balance: tinybars(1) })] }), policy: policy(), xsauce: OK, apyPct: 1.68 });
    expect(p.action).toEqual({ kind: "top_up", agent: DESK, amount: tinybars(5) });
  });

  it("brings money back from xSAUCE when the reserve cannot cover a top-up", () => {
    const b = book({ cfoHbar: tinybars(3.5), stakedHbar: tinybars(10), agents: [forecast({ reportedStatus: "paused" })] });
    expect(ruleDecision({ book: b, policy: policy(), xsauce: OK, apyPct: 1.68 }).action.kind).toBe("unstake");
  });

  it("holds idle money when the yield does not beat the fees, and says by how much", () => {
    const p = ruleDecision({ book: book(), policy: policy(), xsauce: OK, apyPct: 1.68 });
    expect(p.action.kind).toBe("hold");
    expect(p.reason).toMatch(/less than the 5.2000 HBAR a round trip costs/);
  });

  it("stakes idle money (up to the per-move limit) when it is worth it", () => {
    // 5 HBAR at 80% earns 0.33 HBAR in 30 days: still under the 5.2 HBAR round trip, so it holds.
    expect(ruleDecision({ book: book(), policy: policy(), xsauce: OK, apyPct: 80 }).action.kind).toBe("hold");
    // Over a year at 120% it earns 6 HBAR, which beats the fees.
    const p = ruleDecision({ book: book(), policy: policy({ horizonDays: 365 }), xsauce: OK, apyPct: 120 });
    expect(p.action).toEqual({ kind: "stake", amount: tinybars(5) });
  });
});

describe("the LLM's proposal (brain)", () => {
  const input = (): BrainInput => ({
    book: book(),
    policy: policy(),
    market: market(),
    xsauce: OK,
    bonzo: assessBonzo(market()),
    baseline: { action: { kind: "hold" }, reason: "baseline" },
    recent: [],
  });

  it("reads a menu action with its amount", () => {
    expect(parseReply('{"action":"stake","amount_hbar":2.5,"agent":null,"reason":"idle and worth it"}', input())).toEqual({
      action: { kind: "stake", amount: tinybars(2.5) },
      reason: "idle and worth it",
    });
    expect(parseReply('noise {"action":"unstake","amount_hbar":"all","reason":"pull it all"} noise', input())).toMatchObject({ action: { kind: "unstake", amount: "all" } });
  });

  it("fills in the only agent for a top-up", () => {
    expect(parseReply('{"action":"top_up","amount_hbar":1,"reason":"short of runway"}', input())).toMatchObject({ action: { kind: "top_up", agent: DESK } });
  });

  it("rejects replies outside the menu", () => {
    expect(parseReply('{"action":"borrow","amount_hbar":1,"reason":"leverage"}', input())).toHaveProperty("error");
    expect(parseReply('{"action":"stake","reason":"no amount"}', input())).toHaveProperty("error");
    expect(parseReply("I think we should stake", input())).toHaveProperty("error");
  });

  it("falls back to the rule baseline when the model is down or off the menu", async () => {
    const down = await llmDecision(input(), async () => {
      throw new Error("connect ECONNREFUSED");
    });
    expect(down).toMatchObject({ source: "rules", proposal: { reason: "baseline" } });
    const off = await llmDecision(input(), async () => '{"action":"yolo","reason":"to the moon"}');
    expect(off.source).toBe("rules");
    const ok = await llmDecision(input(), async () => '{"action":"hold","amount_hbar":null,"reason":"nothing worth doing"}');
    expect(ok).toMatchObject({ source: "llm", proposal: { action: { kind: "hold" } } });
  });
});

describe("drills", () => {
  it("change a copy of the snapshot and label it", () => {
    const m = market();
    const d = applyDrill(m, "sauce_pool_skew", null);
    expect(d.hbarPerSauce.v2).toBeCloseTo(0.0203 * 1.25);
    expect(d.drill).toBe("sauce_pool_skew");
    expect(m.hbarPerSauce.v2).toBe(0.0203);
    expect(assessXsauce(d, { ratio: null, v2: 0.0203 }, LIMITS).state).toBe("unsafe");
    expect(applyDrill(m, "xsauce_ratio_drop", 1.01).xsauceRatio).toBeCloseTo(0.909);
  });
});

describe("ledger and pulse parsing", () => {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64");
  it("reads the desk's events from HCS messages and skips anything else", () => {
    expect(parseTopicMessage(b64({ v: 1, ts: "2026-12-04T18:32:38.840Z", agent: DESK, kind: "cogs", amountUnits: "1000" }))).toMatchObject({ kind: "cogs" });
    expect(parseTopicMessage(b64({ v: 1, ts: "2026-12-04T18:32:41Z", agent: DESK, kind: "status", status: "active", runwayHours: 3 }))).toMatchObject({ kind: "status" });
    expect(parseTopicMessage(b64({ v: 2, agent: DESK }))).toBeNull();
    expect(parseTopicMessage(b64({ v: 1, ts: "x", agent: DESK, kind: "decision" }))).toBeNull();
    expect(parseTopicMessage("not base64 json")).toBeNull();
  });

  it("turns a bought pulse back into a snapshot without trusting its Bonzo deposit check", () => {
    const s = snapshotFromPulse({
      ts: "t",
      hbarUsd: { network: 1, saucer: 1 },
      hbarPerSauce: { v2: 1, v1: 1 },
      xsauceRatio: 1,
      stakingApyPct: 1,
      bonzo: { paused: false, active: true, frozen: false, oracleOk: true, liquidityTinybars: "42" },
      sources: [],
    });
    expect(s.bonzo).toMatchObject({ liquidity: 42n, preflightOk: false });
  });
});

describe("decision store", () => {
  it("keeps decisions, finds the last real move, and writes a compact audit message", () => {
    const base = {
      ts: new Date(NOW).toISOString(),
      trigger: "manual",
      source: "llm",
      reason: "r",
      verdict: { allowed: true, needsApproval: false, emergency: false, reasons: ["within limits"] },
      inputs: { drill: "sauce_pool_skew: test" },
      steps: [],
      error: null,
    };
    insertDecision({ ...base, action: { kind: "hold" }, status: "held" });
    expect(lastMoveMs()).toBeNull();
    const d = insertDecision({ ...base, action: { kind: "stake", amount: "100" }, status: "running" });
    const before = Date.now();
    updateDecision(d.id, { status: "executed", steps: [{ step: "swap", hash: "0xabc", url: "u" }] });
    // The cooldown runs from when the move finished, not from when it was proposed.
    expect(lastMoveMs()).toBeGreaterThanOrEqual(before);
    const msg = auditMessage(getDecision(d.id)!);
    expect(msg).toMatchObject({ v: 1, agent: "cfo.autark.eth", kind: "decision", status: "executed", txs: ["0xabc"], drill: "sauce_pool_skew: test" });
    expect(JSON.stringify(msg).length).toBeLessThan(1024);
  });
});

describe("smart DCA", () => {
  const p = policy({ dca: { maxBuy: tinybars(1), dailyBudget: tinybars(3) } });
  const sig = (s = {}) => ({ samples: 5, vsAveragePct: 0, volatilityPct: 1, boughtToday: 0n, ...s });
  const check = (b: Book, amount = 1, pol = p, xsauce = OK) =>
    checkAction({ kind: "buy", amount: tinybars(amount) }, { book: b, policy: pol, xsauce, apyPct: 1.68, nowMs: NOW, lastMoveMs: null });

  it("compares the price with earlier looks", () => {
    const s = dcaSignal([{ ts: 1, price: 0.02 }, { ts: 2, price: 0.02 }], 0.019, 0n);
    expect(s.samples).toBe(2);
    expect(s.vsAveragePct).toBeCloseTo(-5);
    expect(s.volatilityPct).toBeCloseTo(Math.sqrt(12.5));
    expect(dcaSignal([], 0.02, 0n).vsAveragePct).toBeNull();
  });

  it("sizes by price and volatility, and waits when dear or short of history", () => {
    const amount = (s = {}) => dcaRule(book({ dca: sig(s) }), p)!.amount;
    expect(amount({ vsAveragePct: -3 })).toBe(tinybars(1));
    expect(amount()).toBe(tinybars(0.5));
    expect(amount({ volatilityPct: 8 })).toBe(tinybars(0.25));
    expect(amount({ vsAveragePct: 3 })).toBe(0n);
    expect(amount({ samples: 2 })).toBe(0n);
    expect(amount({ boughtToday: tinybars(3) })).toBe(0n);
    expect(dcaRule(book(), policy())).toBeNull();
  });

  it("holds the buy to its limits", () => {
    const b = book({ dca: sig() });
    expect(check(b)).toMatchObject({ allowed: true, needsApproval: false });
    expect(check(b, 1.5).allowed).toBe(false);
    expect(check(book({ dca: sig({ boughtToday: tinybars(2.5) }) })).allowed).toBe(false);
    expect(check(book({ dca: sig({ samples: 1 }) })).allowed).toBe(false);
    expect(check(book({ dca: sig(), cfoHbar: tinybars(4) })).allowed).toBe(false);
    expect(check(book({ dca: sig(), agents: [forecast({ reportedStatus: "paused" })] })).allowed).toBe(false);
    expect(check(b, 1, policy()).reasons.join()).toContain("smart DCA is off");
    expect(check(b, 1, p, UNSAFE).allowed).toBe(false);
  });

  it("lets the rules and the model buy", () => {
    const b = book({ dca: sig({ vsAveragePct: -3 }) });
    expect(ruleDecision({ book: b, policy: p, xsauce: OK, apyPct: 1.68 }).action).toEqual({ kind: "buy", amount: tinybars(1) });
    const input = { book: b, policy: p, market: market(), xsauce: OK, bonzo: OK, baseline: { action: { kind: "hold" }, reason: "x" }, recent: [] } as BrainInput;
    expect(parseReply('{"action":"buy","amount_hbar":0.5,"reason":"cheap today"}', input)).toMatchObject({ action: { kind: "buy", amount: tinybars(0.5) } });
    expect(parseReply('{"action":"buy","reason":"cheap today"}', input)).toHaveProperty("error");
  });

  it("keeps spaced price looks and totals the day's buys", () => {
    recordPrice(0.02, NOW);
    recordPrice(0.03, NOW + 60_000);
    recordPrice(0.021, NOW + 10 * 60_000);
    expect(priceHistory(NOW + H).map((s) => s.price)).toEqual([0.02, 0.021]);
    const since = Date.now() - 1000;
    const base = { ts: new Date().toISOString(), trigger: "manual", source: "llm", reason: "r", verdict: { allowed: true, needsApproval: false, emergency: false, reasons: [] }, inputs: {}, steps: [], error: null };
    insertDecision({ ...base, action: { kind: "buy", amount: "50" }, status: "executed" });
    insertDecision({ ...base, action: { kind: "buy", amount: "70" }, status: "refused" });
    expect(boughtSince(since)).toBe(50n);
  });
});

describe("bug fixes", () => {
  const row = (over: Record<string, unknown> = {}) => ({
    ts: new Date().toISOString(),
    trigger: "manual",
    source: "llm",
    reason: "r",
    verdict: { allowed: true, needsApproval: true, emergency: false, reasons: [] },
    inputs: {},
    steps: [],
    error: null,
    action: { kind: "stake", amount: "300000000" },
    status: "pending" as const,
    ...over,
  });

  it("a failed move that sent transactions still starts the cooldown; one that sent nothing does not", () => {
    const prev = lastMoveMs();
    const none = insertDecision(row({ status: "running" }));
    updateDecision(none.id, { status: "failed", error: "preflight" });
    expect(lastMoveMs()).toBe(prev);
    const before = Date.now();
    const half = insertDecision(row({ status: "running" }));
    updateDecision(half.id, { status: "failed", error: "stake reverted", steps: [{ step: "swap", hash: "0x1", url: "u" }] });
    expect(lastMoveMs()).toBeGreaterThanOrEqual(before);
  });

  it("a restart marks moves it cut off as failed, keeping their transactions", () => {
    const d = insertDecision(row({ status: "running", steps: [{ step: "swap", hash: "0x2", url: "u" }] }));
    expect(failInterrupted()).toContain(d.id);
    expect(getDecision(d.id)).toMatchObject({ status: "failed", steps: [{ hash: "0x2" }] });
    expect(getDecision(d.id)!.error).toMatch(/restart/);
    expect(failInterrupted()).not.toContain(d.id);
  });

  it("refuses to queue a second move for approval while one is waiting", () => {
    const waiting = insertDecision(row());
    const v = oneWaitingAtATime({ allowed: true, needsApproval: true, emergency: false, reasons: [] }, pendingDecisions());
    expect(v.allowed).toBe(false);
    expect(v.reasons[0]).toContain(`#${waiting.id}`);
    // Moves that need no approval, and emergency exits, are not held up.
    expect(oneWaitingAtATime({ allowed: true, needsApproval: false, emergency: true, reasons: [] }, pendingDecisions()).allowed).toBe(true);
    // A waiting move past its time limit does not block a new one.
    expect(oneWaitingAtATime({ allowed: true, needsApproval: true, emergency: false, reasons: [] }, pendingDecisions(), Date.now() + 2 * H).allowed).toBe(true);
    expect(isStale(waiting, Date.now() + 2 * H)).toBe(true);
    updateDecision(waiting.id, { status: "rejected" });
  });

  it("reads the ledger newest first so a page cap drops the oldest events, and returns them oldest first", async () => {
    const saved = config.hcs.ledgerTopic;
    (config.hcs as { ledgerTopic: string }).ledgerTopic = "0.0.42";
    const msg = (seq: number) => ({
      sequence_number: seq,
      payer_account_id: "0.0.7",
      message: Buffer.from(JSON.stringify({ v: 1, ts: new Date(NOW + seq * 1000).toISOString(), agent: DESK, kind: "cogs", amountUnits: String(seq) })).toString("base64"),
    });
    const urls: string[] = [];
    const fetchFn = (async (url: string) => {
      urls.push(url);
      const page = urls.length;
      const body = page === 1 ? { messages: [msg(9), msg(8)], links: { next: "/api/v1/topics/0.0.42/messages?p=2" } } : { messages: [msg(7)], links: { next: "/api/v1/topics/0.0.42/messages?p=3" } };
      return new Response(JSON.stringify(body));
    }) as typeof fetch;
    try {
      const r = await readLedger({ sinceMs: NOW, fetchFn, maxPages: 2, publishers: ["0.0.7"] });
      expect(urls[0]).toContain("order=desc");
      expect(urls[1]).toContain("/topics/0.0.42/messages?p=2");
      expect(r.source).toBe("hcs");
      expect(r.lastSequence).toBe(9);
      expect(r.events.map((e) => (e as { amountUnits: string }).amountUnits)).toEqual(["7", "8", "9"]);
    } finally {
      (config.hcs as { ledgerTopic: string }).ledgerTopic = saved;
    }
  });
});
