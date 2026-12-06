import { BudgetLedger, type AgentStatus } from "@autark/core";
import { deskBooks } from "../desk/books.js";
import { EXPLORER_TX, config } from "../config.js";
import { usdcBalance } from "../agents/wallet.js";
import { asDesk, DESK_AGENT, isDeskName, publishLedger, publishStatus } from "../desk/hcs.js";
import { refreshAfterJob } from "../desk/solvency.js";
import { parsePrivateKey, transferFrom } from "../hedera/operator.js";
import { log } from "../log.js";
import { getUserDesk } from "../desk/userDesk.js";
import { deskNameOf } from "../fleet/childDesk.js";
import { fleetKey } from "../fleet/accounts.js";
import { withWalletLock } from "../agents/wallet.js";
import { autoFirms, currentCtx, defaultCtx, lockFor, signingCtx, userCtx, withCtx } from "./ctx.js";
import { getService } from "../registry/store.js";
import { capForWallet } from "../x402/spendCap.js";
import { dailyRoom } from "../x402/userCap.js";
import { SafePayer } from "../x402/safePayer.js";
import { bonzoPreflight } from "./bonzo.js";
import { snapshotFromPulse } from "./pulse.js";
import { PreflightError, TxRevertedError, type TxStep } from "./bonzo.js";
import { brainFacts, llmDecision } from "./brain.js";
import { readLedger } from "./ledger.js";
import { readMarket, readPositions, type Positions } from "./market.js";
import {
  actionFromJson,
  actionJson,
  assessBonzo,
  dcaSignal,
  assessXsauce,
  checkAction,
  describe,
  forecastAgent,
  hbar,
  ruleDecision,
  tinybars,
  type Action,
  type Book,
  type MarketSnapshot,
  type Policy,
  type Proposal,
  type VenueHealth,
  type Verdict,
} from "./model.js";
import { quoteHbarToSauce, quoteSauceToHbar, sauceBalance, stakeSauce, swapHbarForSauce, swapSauceForHbar, unstakeXsauce } from "./saucerswap.js";
import {
  addCfoLooseSauce,
  addDcaSauce,
  movableSauce,
  boughtSince,
  CFO_AGENT,
  dcaSauce,
  priceHistory,
  recordPrice,
  failInterrupted,
  getDecision,
  getState,
  insertDecision,
  lastMoveMs,
  listDecisions,
  pendingDecisions,
  publishDecision,
  setState,
  updateDecision,
  type DecisionRow,
} from "./store.js";

/**
 * The CFO's loop: read the books and the market, decide, check the guardrails, then act, wait for a human, or refuse.
 * One tick at a time (a mutex), and every outcome is logged and published.
 */

const PENDING_TTL_MS = 30 * 60_000;

/** Autark's own CFO needs its env account; a user's context only exists once it has an account and key. */
export const cfoConfigured = () => Boolean(currentCtx().accountId && currentCtx().privateKey && currentCtx().privateKey !== "0x");

export function policyFromConfig(): Policy {
  const c = config.cfo;
  const l = currentCtx().limits;
  return {
    maxMove: tinybars(l.maxMoveHbar),
    approveAbove: tinybars(l.approveAboveHbar),
    gasReserve: tinybars(l.gasReserveHbar),
    minRunwayHours: c.minRunwayHours,
    targetRunwayHours: c.targetRunwayHours,
    minTopUp: tinybars(Number(process.env.CFO_MIN_TOP_UP_HBAR ?? "1")),
    minStake: tinybars(Number(process.env.CFO_MIN_STAKE_HBAR ?? "1")),
    cooldownMs: c.cooldownMin * 60_000,
    gasPerCall: tinybars(Number(process.env.CFO_GAS_PER_CALL_HBAR ?? "1.3")),
    requireBreakEven: (process.env.CFO_REQUIRE_BREAK_EVEN ?? "1") !== "0",
    horizonDays: Number(process.env.CFO_HORIZON_DAYS ?? "30"),
    sweepEnabled: process.env.CFO_SWEEP === "1",
    agentFloor: tinybars(Number(process.env.CFO_AGENT_FLOOR_HBAR ?? "10")),
    maxSlippageBps: Number(process.env.CFO_MAX_SLIPPAGE_BPS ?? "300"),
    ...(process.env.CFO_DCA === "1"
      ? { dca: { maxBuy: tinybars(Number(process.env.CFO_DCA_MAX_HBAR ?? "1")), dailyBudget: tinybars(Number(process.env.CFO_DCA_DAILY_HBAR ?? "3")) } }
      : {}),
  };
}

/** The agents the CFO funds: today the Export Desk, the fleet member that spends. */
export function fleet(): { agent: string; accountId: string; key: string }[] {
  // A user's CFO funds the user's own desk, if they have one.
  if (!currentCtx().isDefault) {
    const d = getUserDesk(currentCtx().firm);
    return d ? [{ agent: deskNameOf(d), accountId: d.accountId, key: fleetKey(d.serviceId) }] : [];
  }
  const desk = config.payTo.travelBrief || config.travelBriefAccountId;
  return desk ? [{ agent: DESK_AGENT, accountId: desk, key: config.travelBriefKey }] : [];
}

// ---------------------------------------------------------------------------------------------------------------------
// Drills: a one-shot change to the next snapshot, so the circuit breaker can be shown without moving a real market.
// Every decision made on a drilled snapshot carries the drill's name, in SQLite and on HCS.
// ---------------------------------------------------------------------------------------------------------------------

export const DRILLS = {
  hbar_price_split: "SaucerSwap's HBAR price shown 20% below the network rate",
  sauce_pool_skew: "the SAUCE V2 pool price shown 25% higher, as if someone pushed the pool",
  xsauce_ratio_drop: "the xSAUCE ratio shown 10% lower than last seen",
} as const;
export type DrillKind = keyof typeof DRILLS;
let armed: DrillKind | null = null;
export const armDrill = (kind: DrillKind) => (armed = kind);

export function applyDrill(m: MarketSnapshot, kind: DrillKind, lastRatio: number | null): MarketSnapshot {
  const out: MarketSnapshot = { ...m, hbarUsd: { ...m.hbarUsd }, hbarPerSauce: { ...m.hbarPerSauce }, drill: kind };
  if (kind === "hbar_price_split" && out.hbarUsd.saucer !== null) out.hbarUsd.saucer *= 0.8;
  if (kind === "sauce_pool_skew" && out.hbarPerSauce.v2 !== null) out.hbarPerSauce.v2 *= 1.25;
  if (kind === "xsauce_ratio_drop") out.xsauceRatio = (lastRatio ?? out.xsauceRatio ?? 1) * 0.9;
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// Buying its data: the CFO pays defi-pulse over x402 for each look at the market, from its own account.
// ---------------------------------------------------------------------------------------------------------------------

export const PULSE_ID = "defi-pulse";
export type DataReceipt =
  | { source: "x402"; service: string; paidTinybars: string; txHash: string | null; explorer: string | null }
  | { source: "direct"; reason: string };

let pulsePayer: SafePayer | null = null; // Autark's CFO only

export async function buyMarket(): Promise<{ market: MarketSnapshot; receipt: DataReceipt }> {
  const direct = async (reason: string) => ({ market: await readMarket(), receipt: { source: "direct" as const, reason } });
  if (process.env.CFO_BUY_DATA === "0") return direct("CFO_BUY_DATA=0");
  if (!currentCtx().isDefault) return direct("read directly (only Autark's CFO buys data over x402)");
  const svc = getService(PULSE_ID);
  if (!svc) return direct(`${PULSE_ID} is not listed`);
  try {
    pulsePayer ??= new SafePayer(config.cfo.privateKey as `0x${string}`, capForWallet(config.cfo.accountId), config.cfo.accountId);
    const r = await pulsePayer.call(svc, {}, { budget: new BudgetLedger(BigInt(svc.price) * 2n), runId: `cfo-${Date.now()}`, timeoutMs: 90_000 });
    if (!r.ok || !r.data) return direct(`buying ${PULSE_ID} failed: ${r.reason ?? r.status}`);
    const market = snapshotFromPulse(r.data as any);
    // Whether Bonzo would take the CFO's own money is checked by the CFO itself.
    const pre = await bonzoPreflight().catch(() => null);
    if (market.bonzo) {
      market.bonzo.preflightOk = pre?.ok ?? false;
      market.bonzo.preflightReason = pre && !pre.ok ? pre.reason : pre ? null : "simulation failed";
    }
    return {
      market,
      receipt: { source: "x402", service: PULSE_ID, paidTinybars: r.paid.toString(), txHash: r.txHash ?? null, explorer: r.explorerUrl ?? null },
    };
  } catch (err: any) {
    return direct(`buying ${PULSE_ID} failed: ${String(err?.message ?? err).slice(0, 120)}`);
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Gathering
// ---------------------------------------------------------------------------------------------------------------------

export interface Picture {
  market: MarketSnapshot;
  positions: Positions;
  book: Book;
  xsauce: VenueHealth;
  bonzo: VenueHealth;
  ledger: { source: "hcs" | "local"; topic: string | null; lastSequence: number | null; events: number; untrusted: number };
  data: DataReceipt;
  policy: Policy;
}

/** `buy` pays defi-pulse for the market data (decisions do); the page's overview reads it directly for free. */
export async function gather(opts: { drill?: DrillKind | null; buy?: boolean } = {}): Promise<Picture> {
  const policy = policyFromConfig();
  const now = Date.now();
  const members = fleet();
  const noBooks = members.length === 0 && !currentCtx().isDefault;
  const [bought, positions, ledger, balances] = await Promise.all([
    opts.buy ? buyMarket() : readMarket().then((market) => ({ market, receipt: { source: "direct" as const, reason: "overview (not a decision)" } })),
    readPositions(),
    noBooks ? Promise.resolve({ events: [], untrusted: 0, source: "local" as const, topic: null, lastSequence: null }) : readLedger({ sinceMs: now - 7 * 24 * 3_600_000 }),
    Promise.all(members.map((m) => usdcBalance(m.accountId).catch(() => 0n))),
  ]);
  const last = { ratio: numberState("xsauce_ratio_high"), v2: numberState("sauce_v2_last") };
  const rawMarket = bought.market;
  const market = opts.drill ? applyDrill(rawMarket, opts.drill, last.ratio) : rawMarket;
  const xsauce = assessXsauce(market, last, {
    maxDeviationPct: config.cfo.maxPriceDeviationPct,
    maxPoolGapPct: config.cfo.maxPoolGapPct,
    maxJumpPct: config.cfo.maxJumpPct,
  });
  // Judged against the looks before this one, then this look joins them.
  const dca = policy.dca ? dcaSignal(priceHistory(now), market.hbarPerSauce.v2, boughtSince(now - 24 * 3_600_000)) : undefined;
  // Remembered values only move on a decision's own look at real data. A drill must not change what the breaker
  // compares against, and neither may the page's polling: it would absorb a sudden move before a decision saw it.
  if (opts.buy && !market.drill) {
    if (market.xsauceRatio !== null && (last.ratio === null || market.xsauceRatio > last.ratio)) setState("xsauce_ratio_high", String(market.xsauceRatio));
    if (market.hbarPerSauce.v2 !== null) setState("sauce_v2_last", String(market.hbarPerSauce.v2));
    if (market.hbarPerSauce.v2 !== null) recordPrice(market.hbarPerSauce.v2, now);
  }
  // The desk's books under its former names are still its books.
  const events = asDesk(ledger.events);
  const agents = members.map((m, i) => forecastAgent({ agent: m.agent, accountId: m.accountId, balance: balances[i], events, nowMs: now }));
  return {
    market,
    positions,
    book: { cfoHbar: positions.cfoHbar, stakedHbar: positions.stakedHbar, agents, ...(dca ? { dca } : {}) },
    xsauce,
    bonzo: assessBonzo(market),
    ledger: { source: ledger.source, topic: ledger.topic, lastSequence: ledger.lastSequence, events: ledger.events.length, untrusted: ledger.untrusted },
    data: bought.receipt,
    policy,
  };
}

const numberState = (k: string) => {
  const v = getState(k);
  return v === null ? null : Number(v);
};

// ---------------------------------------------------------------------------------------------------------------------
// Executing
// ---------------------------------------------------------------------------------------------------------------------

const slip = (q: bigint, p: Policy) => (q * BigInt(10_000 - p.maxSlippageBps)) / 10_000n;

async function hederaTransfer(step: string, from: string, key: string, to: string, amount: bigint): Promise<TxStep> {
  const r = await transferFrom({ from, key: parsePrivateKey(key), to, amount, asset: "0.0.0" });
  if (r.outcome !== "settled") throw new Error(`${step}: ${r.outcome === "failed" ? r.reason : `outcome unknown (${r.reason})`}`);
  return { step, hash: r.transactionId as `0x${string}`, url: `${EXPLORER_TX}${r.transactionId}` };
}

/** SAUCE that staking may move: not what the CFO bought to hold, and in a user's wallet only what the CFO's own moves left. */
async function looseSauce(): Promise<bigint> {
  return movableSauce(await sauceBalance());
}

/**
 * Runs one step that changes the wallet's SAUCE. A user's CFO credits itself with the change (a swap's output before it
 * is staked, an unstake's before it is sold, a remainder): that, never the user's own DCA savings, is what it may move.
 * Execution holds the user's wallet lock, so no DCA trade lands between the two balance reads.
 */
async function ownSauceStep<T>(fn: () => Promise<T>): Promise<T> {
  if (currentCtx().isDefault) return fn();
  const before = await sauceBalance();
  try {
    return await fn();
  } finally {
    const after = await sauceBalance().catch(() => null);
    if (after !== null) addCfoLooseSauce(after - before);
  }
}

/**
 * Carries out an action, appending every transaction to `steps` as it lands, so a move that fails halfway (a swap
 * done, the stake not) still shows exactly what went through.
 */
export async function execute(a: Action, p: Policy, decisionId: number, steps: TxStep[] = []): Promise<TxStep[]> {
  switch (a.kind) {
    case "hold":
      return steps;
    case "buy": {
      const quote = await quoteHbarToSauce(a.amount);
      const before = await sauceBalance();
      steps.push(await swapHbarForSauce(a.amount, slip(quote, p)));
      addDcaSauce((await sauceBalance()) - before);
      return steps;
    }
    case "stake": {
      const quote = await quoteHbarToSauce(a.amount);
      steps.push(await ownSauceStep(() => swapHbarForSauce(a.amount, slip(quote, p))));
      const sauce = await looseSauce();
      steps.push(...(await ownSauceStep(() => stakeSauce(sauce))));
      return steps;
    }
    case "unstake": {
      const pos = await readPositions();
      if (pos.xsauce === 0n && pos.sauce === 0n) throw new Error("nothing staked");
      const proportional = a.amount !== "all" && pos.valuedBy !== "unknown" && a.amount < pos.stakedHbar;
      const share = proportional ? (pos.xsauce * (a.amount as bigint)) / pos.stakedHbar : pos.xsauce;
      if (share > 0n) steps.push(...(await ownSauceStep(() => unstakeXsauce(share))));
      const sauce = await looseSauce();
      const quote = await quoteSauceToHbar(sauce);
      steps.push(...(await ownSauceStep(() => swapSauceForHbar(sauce, slip(quote, p)))));
      return steps;
    }
    case "top_up": {
      const m = fleet().find((x) => x.agent === a.agent);
      if (!m) throw new Error(`unknown agent ${a.agent}`);
      const step = await hederaTransfer(`top up ${a.agent}`, signingCtx().accountId, signingCtx().privateKey, m.accountId, a.amount);
      steps.push(step);
      // The desk's own books on HCS record the money coming in, and its status is recomputed from the new balance.
      if (m.agent === DESK_AGENT) {
        await publishLedger({ agent: DESK_AGENT, kind: "transfer", amountUnits: a.amount.toString(), counterparty: currentCtx().accountId, txId: step.hash, jobId: `cfo-${decisionId}` }).catch(() => {});
        await republishDeskStatus().catch(() => {});
      } else if (!currentCtx().isDefault) {
        // A user's desk reopens once its new balance covers a job again.
        refreshAfterJob(await usdcBalance(m.accountId), undefined, m.agent);
      }
      return steps;
    }
    case "sweep": {
      const m = fleet().find((x) => x.agent === a.agent);
      if (!m?.key) throw new Error(`no key for ${a.agent}`);
      const step = await hederaTransfer(`sweep ${a.agent}`, m.accountId, m.key, currentCtx().accountId, a.amount);
      steps.push(step);
      if (m.agent === DESK_AGENT) {
        await publishLedger({ agent: DESK_AGENT, kind: "transfer", amountUnits: (-a.amount).toString(), counterparty: currentCtx().accountId, txId: step.hash, jobId: `cfo-${decisionId}` }).catch(() => {});
      }
      return steps;
    }
  }
}

/**
 * After money reaches the desk, its status is recomputed from the new balance (a paused desk reopens) and published
 * with the runway the desk itself computes, so its books on HCS stay the single source of truth.
 */
export async function republishDeskStatus() {
  const desk = fleet().find((m) => m.agent === DESK_AGENT);
  if (!desk) return null;
  const balance = await usdcBalance(desk.accountId);
  refreshAfterJob(balance);
  const books = await deskBooks();
  return publishStatus({ agent: DESK_AGENT, status: books.status as AgentStatus, runwayHours: books.runwayHours, balanceUnits: books.balanceUnits });
}

/** A stored action, with a desk move proposed under one of its former names pointed at its current one. */
function storedAction(json: unknown): Action {
  const a = actionFromJson(json);
  return (a.kind === "top_up" || a.kind === "sweep") && isDeskName(a.agent) ? { ...a, agent: DESK_AGENT } : a;
}

async function run(d: DecisionRow, p: Policy): Promise<DecisionRow> {
  const action = storedAction(d.action);
  // A user's CFO spends from the wallet their own daily limit covers: a move that would go past it does not start.
  const out = action.kind === "buy" || action.kind === "stake" || action.kind === "top_up" ? action.amount : 0n;
  if (!currentCtx().isDefault && out > 0n) {
    const room = dailyRoom(currentCtx().firm, currentCtx().accountId);
    if (room !== null && out > room) {
      return updateDecision(d.id, { status: "refused", error: `your daily spending limit has ${hbar(room)} HBAR left today; this move needs ${hbar(out)}` })!;
    }
  }
  updateDecision(d.id, { status: "running" });
  const steps: TxStep[] = [];
  try {
    // A user's CFO signs with their agent wallet, which their DCA and runs also use: one signer at a time, or nonces collide.
    const exec = () => execute(action, p, d.id, steps);
    if (currentCtx().isDefault) await exec();
    else await withWalletLock(currentCtx().firm, exec);
    return updateDecision(d.id, { status: "executed", steps })!;
  } catch (err: any) {
    if (err instanceof TxRevertedError) steps.push(err.txStep);
    const msg = err instanceof PreflightError ? err.message : String(err?.message ?? err).slice(0, 300);
    const partial = steps.length && !(err instanceof TxRevertedError && steps.length === 1) ? ` (${steps.length} transaction(s) went out first; see them below)` : "";
    log("warn", "cfo: action failed", { id: d.id, error: msg });
    return updateDecision(d.id, { status: "failed", error: msg + partial, steps })!;
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// The tick
// ---------------------------------------------------------------------------------------------------------------------

const round2 = (n: number | null) => (n === null ? null : Math.round(n * 100) / 100);

function inputsOf(pic: Picture, baseline: Proposal, note?: string) {
  const facts = brainFacts({ book: pic.book, policy: pic.policy, market: pic.market, xsauce: pic.xsauce, bonzo: pic.bonzo, baseline, recent: [] });
  return { ...facts, ledger: pic.ledger, data: pic.data, ...(pic.book.dca ? { dcaSignal: { samples: pic.book.dca.samples, vsAveragePct: round2(pic.book.dca.vsAveragePct), volatilityPct: round2(pic.book.dca.volatilityPct) } } : {}), drill: pic.market.drill ? `${pic.market.drill}: ${DRILLS[pic.market.drill as DrillKind]}` : null, ...(note ? { note } : {}) };
}

/**
 * One move waits for a person at a time: otherwise every tick could queue the same stake, and approving them all
 * would move several times what any one of them asked for. Changes the verdict in place.
 */
export function oneWaitingAtATime(verdict: Verdict, pending: DecisionRow[], nowMs = Date.now()): Verdict {
  const waiting = verdict.allowed && verdict.needsApproval ? pending.find((d) => !isStale(d, nowMs)) : undefined;
  if (waiting) {
    verdict.allowed = false;
    verdict.needsApproval = false;
    verdict.reasons = [`#${waiting.id} (${describe(actionFromJson(waiting.action))}) is already waiting for a person`];
  }
  return verdict;
}

export const isStale = (d: DecisionRow, nowMs = Date.now()) => nowMs - Date.parse(d.ts) > PENDING_TTL_MS;

function expireStale() {
  for (const d of pendingDecisions()) {
    if (isStale(d)) void publishDecision(updateDecision(d.id, { status: "expired", decided_by: "timeout" })!);
  }
}

export async function tick(trigger: "manual" | "auto" | "drill" = "manual"): Promise<DecisionRow> {
  return lockFor(currentCtx().firm).runExclusive(async () => {
    expireStale();
    const drill = currentCtx().isDefault ? armed : null;
    armed = null;
    const pic = await gather({ drill, buy: true });
    const baseline = ruleDecision({ book: pic.book, policy: pic.policy, xsauce: pic.xsauce, apyPct: pic.market.stakingApyPct });

    let proposal: Proposal;
    let source: string;
    let note: string | undefined;
    if (pic.xsauce.state === "unsafe" && pic.book.stakedHbar > 0n) {
      // Safety never waits on a model.
      proposal = baseline;
      source = "circuit-breaker";
    } else {
      const recent = listDecisions(5).map((d) => ({ ts: d.ts, action: describe(actionFromJson(d.action)), status: d.status }));
      const r = await llmDecision({ book: pic.book, policy: pic.policy, market: pic.market, xsauce: pic.xsauce, bonzo: pic.bonzo, baseline, recent });
      proposal = r.proposal;
      source = r.source;
      if (r.source === "rules") note = r.note;
    }
    return decide(proposal, source, trigger, pic, baseline, note);
  });
}

/** A proposal made by a person (admin), put through exactly the same guardrails. */
export async function propose(action: Action, reason: string, by: string): Promise<DecisionRow> {
  return lockFor(currentCtx().firm).runExclusive(async () => {
    const pic = await gather({ buy: true });
    const baseline = ruleDecision({ book: pic.book, policy: pic.policy, xsauce: pic.xsauce, apyPct: pic.market.stakingApyPct });
    return decide({ action, reason: `${reason} (proposed by ${by})` }, "manual", "manual", pic, baseline);
  });
}

async function decide(proposal: Proposal, source: string, trigger: string, pic: Picture, baseline: Proposal, note?: string): Promise<DecisionRow> {
  const verdict = checkAction(proposal.action, {
    book: pic.book,
    policy: pic.policy,
    xsauce: pic.xsauce,
    apyPct: pic.market.stakingApyPct,
    nowMs: Date.now(),
    lastMoveMs: lastMoveMs(),
  });
  oneWaitingAtATime(verdict, pendingDecisions());
  const status: DecisionRow["status"] = !verdict.allowed ? "refused" : proposal.action.kind === "hold" ? "held" : verdict.needsApproval ? "pending" : "running";
  let d = insertDecision({
    ts: new Date().toISOString(),
    trigger,
    source,
    action: actionJson(proposal.action),
    reason: proposal.reason,
    verdict,
    status,
    inputs: inputsOf(pic, baseline, note),
    steps: [],
    error: null,
  });
  if (status === "running") d = await run(d, pic.policy);
  return publishDecision(d);
}

/** A human approves a pending move. The guardrails run again on fresh data: prices may have moved while it waited. */
export async function approve(id: number, by: string): Promise<DecisionRow> {
  return lockFor(currentCtx().firm).runExclusive(async () => {
    const d = getDecision(id);
    if (!d) throw new CfoError("no such decision", 404);
    if (d.status !== "pending") throw new CfoError(`decision ${id} is ${d.status}, not pending`, 409);
    if (isStale(d)) {
      await publishDecision(updateDecision(id, { status: "expired", decided_by: "timeout" })!);
      throw new CfoError(`decision ${id} waited more than ${PENDING_TTL_MS / 60_000} min and expired; ask the CFO again`, 409);
    }
    const pic = await gather({ buy: true });
    const verdict = checkAction(storedAction(d.action), {
      book: pic.book,
      policy: pic.policy,
      xsauce: pic.xsauce,
      apyPct: pic.market.stakingApyPct,
      nowMs: Date.now(),
      lastMoveMs: lastMoveMs(),
    });
    if (!verdict.allowed) {
      return publishDecision(updateDecision(id, { status: "refused", decided_by: by, error: `re-checked at approval: ${verdict.reasons.join("; ")}` })!);
    }
    updateDecision(id, { decided_by: by });
    return publishDecision(await run(getDecision(id)!, pic.policy));
  });
}

export async function reject(id: number, by: string): Promise<DecisionRow> {
  // Under the same lock as approve, so a reject and an approve of one move cannot both go through.
  return lockFor(currentCtx().firm).runExclusive(async () => {
    const d = getDecision(id);
    if (!d) throw new CfoError("no such decision", 404);
    if (d.status !== "pending") throw new CfoError(`decision ${id} is ${d.status}, not pending`, 409);
    return publishDecision(updateDecision(id, { status: "rejected", decided_by: by })!);
  });
}

export class CfoError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 | 503 = 400,
  ) {
    super(message);
  }
}

let timer: NodeJS.Timeout | null = null;
let passRunning = false;

const warnTick = (who: string) => (err: any) => log("warn", "cfo: tick failed", { firm: who, error: String(err?.message ?? err).slice(0, 200) });

/** Ticks every firm whose CFO is on auto, one after another and at most MAX_FIRMS_PER_PASS, so many users cannot pile up. */
const MAX_FIRMS_PER_PASS = 25;
export async function tickUserFirms() {
  if (passRunning) return;
  passRunning = true;
  try {
    for (const user of autoFirms().slice(0, MAX_FIRMS_PER_PASS)) {
      try {
        await withCtx(userCtx(user), () => tick("auto"));
      } catch (err) {
        warnTick(user)(err);
      }
    }
  } finally {
    passRunning = false;
  }
}

/** Called once by the server at start: clears moves a restart cut off, then runs the loop. Autark's own only if CFO_AUTO=1. */
export function startCfoLoop() {
  const cut = failInterrupted();
  if (cut.length) log("warn", "cfo: moves interrupted by a restart marked failed", { ids: cut });
  if (timer) return;
  const own = config.cfo.auto && cfoConfigured();
  log("info", "cfo: decision loop on", { everyMin: config.cfo.intervalMs / 60_000, autark: own, agent: CFO_AGENT });
  timer = setInterval(() => {
    if (own) withCtx(defaultCtx(), () => tick("auto")).catch(warnTick("autark"));
    void tickUserFirms();
  }, config.cfo.intervalMs);
  timer.unref();
}
