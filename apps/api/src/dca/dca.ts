import { PrivateKey } from "@hiero-ledger/sdk";
import { z } from "zod";
import { agentAccountId, agentEvmAddress, agentSigningKey, withWalletLock } from "../agents/wallet.js";
import { resolvePlannerLlm } from "../agents/llm.js";
import { TxRevertedError, type TxStep } from "../cfo/bonzo.js";
import { publicClient, signerFor, WEI_PER_TINYBAR } from "../cfo/evm.js";
import { readTokenPrices } from "../cfo/market.js";
import {
  checkAction,
  DCA_MIN_SAMPLES,
  dcaRule,
  dcaSignal,
  deviationPct,
  fmt,
  hbar,
  tinybars,
  type Book,
  type DcaSignal,
  type Policy,
  type PriceSample,
  type VenueHealth,
} from "../cfo/model.js";
import { longZero } from "../cfo/evm.js";
import { tokenBalance } from "../cfo/bonzo.js";
import { quoteHbarToSauce, quoteSauceToHbar, swapHbarForSauce, swapSauceForHbar } from "../cfo/saucerswap.js";
import { cfoSauceOf } from "../cfo/store.js";
import { priceHistory, publishAudit, recordPrice } from "../cfo/store.js";
import { ASSET, config } from "../config.js";
import { firmListings } from "../firm/firm.js";
import { ensureTokenAssociated } from "../hedera/operator.js";
import { chat, redactSecret, type ChatMessage } from "../llm.js";
import { log } from "../log.js";
import { getLimits, DAY_MS } from "../x402/userCap.js";
import { spentSince } from "../registry/store.js";
import { type Token, TOKENS, type TokenSymbol } from "./tokens.js";
import { addDecision, dcaSpentSince, failInterruptedDca, type DcaSettings, getSettings, lastBuyMs, listFor, patchDecision, type DcaDecision } from "./store.js";

/**
 * Smart DCA for any signed-in user: their agent decides whether to buy a listed token (SAUCE or HLQT) with their agent wallet's HBAR, how
 * much, or to wait. It is the savings side of the user's firm: it may only spend the share of their listings' recent
 * earnings they set aside. It decides only when the user asks. The CFO's buy guardrails apply too, plus the user's
 * daily limit; their own model plans it if they saved one.
 */

const pricesOf = (t: Token) => readTokenPrices(longZero(t.id), t.decimals);
const heldBy = (user: string, t: Token) => tokenBalance(longZero(t.id), agentEvmAddress(user) as `0x${string}`);
export const DEFAULTS: DcaSettings = { maxBuy: tinybars(1), sharePct: 20 };
/** How far back earnings, and the buys made from them, are counted. */
export const SAVINGS_DAYS = 30;
export const CEILING = { minBuy: tinybars(0.1), maxBuy: tinybars(5), dailyBudget: tinybars(20) };
/** HBAR left in the wallet for fees, and the fee allowed for one swap. */
const GAS_RESERVE = tinybars(1);
const GAS_PER_SWAP = tinybars(1);
const COOLDOWN_MS = 5 * 60_000;
const ASK_EVERY_MS = 60_000;
const SAMPLE_EVERY_MS = 10 * 60_000;

export class DcaError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 409 | 429 | 502 | 503 = 400,
  ) {
    super(message);
  }
}

/** SaucerSwap testnet addresses and HBAR spending: the feature only exists on that setup. */
export const dcaAvailable = () => ASSET === "0.0.0" && config.hedera.network === "testnet";

export const settingsFor = (user: string) => getSettings(user) ?? DEFAULTS;

export interface Savings {
  earned: bigint;
  /** The user's share of `earned`. */
  setAside: bigint;
  /** What was already put into coins in the same period. */
  saved: bigint;
  /** Set aside and not yet used: the most DCA may still spend. */
  available: bigint;
}

export function savingsFrom(earned: bigint, saved: bigint, sharePct: number): Savings {
  const setAside = (earned * BigInt(sharePct)) / 100n;
  return { earned, setAside, saved, available: setAside > saved ? setAside - saved : 0n };
}

/** Earnings are what others paid for the user's listings; their own purchases do not count. */
export function savingsFor(user: string, sharePct: number, now = Date.now()): Savings {
  const since = new Date(now - SAVINGS_DAYS * DAY_MS).toISOString();
  const earned = firmListings(user, since).reduce((sum, l) => sum + l.earned, 0n);
  const account = agentAccountId(user);
  return savingsFrom(earned, account ? dcaSpentSince(since, account) : 0n, sharePct);
}

/** Whether a token's price can be trusted for a buy: two pools agree and it has not jumped since the last look. */
export function sauceHealth(prices: { v2: number | null; v1: number | null }, last: number | null): VenueHealth {
  const health = (state: VenueHealth["state"], why: string): VenueHealth => ({ venue: "xsauce", state, reasons: [why] });
  const { v2, v1 } = prices;
  if (v2 === null || v1 === null) return health("degraded", "a price pool is unreadable");
  const gap = deviationPct(v2, v1);
  if (gap > config.cfo.maxPoolGapPct) return health("unsafe", `the two price pools disagree by ${gap.toFixed(2)}%`);
  if (last !== null && deviationPct(v2, last) > config.cfo.maxJumpPct) return health("unsafe", `the price moved ${deviationPct(v2, last).toFixed(2)}% since the last look`);
  return health("ok", "two pools agree and the price is steady");
}

export interface Look {
  price: number | null;
  health: VenueHealth;
  signal: DcaSignal;
}

export function lookFrom(prices: { v2: number | null; v1: number | null }, history: PriceSample[], boughtToday: bigint): Look {
  const last = history.length ? history[history.length - 1].price : null;
  return { price: prices.v2, health: sauceHealth(prices, last), signal: dcaSignal(history, prices.v2, boughtToday) };
}

/** The 24-hour budget is whatever is still set aside, never above the platform's ceiling. */
const budgetFor = (boughtToday: bigint, available: bigint) => {
  const budget = boughtToday + available;
  return budget < CEILING.dailyBudget ? budget : CEILING.dailyBudget;
};

const bookAndPolicy = (balance: bigint, signal: DcaSignal, s: { maxBuy: bigint; dailyBudget: bigint }) => ({
  book: { cfoHbar: balance, stakedHbar: 0n, agents: [], dca: signal } satisfies Book,
  // Only the fields a buy is checked against matter; staking and top-ups do not exist here.
  policy: {
    maxMove: s.maxBuy,
    approveAbove: s.maxBuy,
    gasReserve: GAS_RESERVE,
    gasPerCall: GAS_PER_SWAP,
    cooldownMs: COOLDOWN_MS,
    minRunwayHours: 0,
    targetRunwayHours: 0,
    minTopUp: 0n,
    minStake: 0n,
    requireBreakEven: false,
    horizonDays: 30,
    sweepEnabled: false,
    agentFloor: 0n,
    maxSlippageBps: 300,
    dca: s,
  } satisfies Policy,
});

const reply = z.object({ action: z.enum(["buy", "hold"]), amount_hbar: z.number().positive().nullable().optional(), reason: z.string().min(3).max(600) });

const system = (symbol: string) => `You run dollar-cost averaging into ${symbol} (a token on SaucerSwap, Hedera) for one person, with their HBAR.
Decide: buy now, and how much, or wait. Buy more when the token is below its recent average, less or nothing when it is above
it, and smaller when the price is choppy. Waiting is a good answer. Code enforces the limits in the facts; stay inside them.
Reply with JSON only: {"action": "buy" | "hold", "amount_hbar": number | null, "reason": "one or two plain sentences with the numbers that decided it"}`;

export interface Choice {
  kind: "buy" | "hold";
  amount: bigint;
  reason: string;
  source: "llm" | "rules";
  note: string | null;
}

/** The model's choice, or the rules' when no model answers properly. */
export async function choose(
  balance: bigint,
  look: Look,
  settings: DcaSettings,
  available: bigint,
  chatFn: (m: ChatMessage[]) => Promise<string>,
  secret = "",
  symbol = "SAUCE",
): Promise<Choice> {
  const limits = { maxBuy: settings.maxBuy, dailyBudget: budgetFor(look.signal.boughtToday, available) };
  const { book, policy } = bookAndPolicy(balance, look.signal, limits);
  const rules = (note: string): Choice => {
    const r = dcaRule(book, policy)!;
    // A buy smaller than the minimum is not worth its fee.
    const amount = r.amount > 0n && r.amount < CEILING.minBuy ? CEILING.minBuy : r.amount;
    return { kind: amount > 0n ? "buy" : "hold", amount, reason: r.reason, source: "rules", note };
  };
  const wait = (reason: string): Choice => ({ kind: "hold", amount: 0n, reason, source: "rules", note: null });
  if (available < CEILING.minBuy) return wait(`Waiting: ${fmt(available)} is set aside from your earnings, and a buy needs at least ${fmt(CEILING.minBuy)}.`);
  // Nothing to judge or nothing safe to do: say so without spending a model call.
  if (look.health.state !== "ok") return { ...rules(""), kind: "hold", amount: 0n, reason: `Waiting: ${look.health.reasons.join("; ")}`, note: null };
  if (look.signal.samples < DCA_MIN_SAMPLES) return { ...rules(""), note: null };
  const facts = {
    wallet_hbar: hbar(balance),
    keep_for_fees_hbar: hbar(GAS_RESERVE),
    max_buy_hbar: hbar(settings.maxBuy),
    set_aside_from_earnings_still_unspent_hbar: hbar(available),
    smallest_buy_hbar: hbar(CEILING.minBuy),
    fee_per_buy_hbar: "about 0.5",
    token: symbol,
    price_hbar_per_token: look.price,
    price_vs_recent_average_pct: look.signal.vsAveragePct === null ? null : Number(look.signal.vsAveragePct.toFixed(2)),
    volatility_pct_per_look: look.signal.volatilityPct === null ? null : Number(look.signal.volatilityPct.toFixed(2)),
    earlier_price_looks: look.signal.samples,
  };
  try {
    const text = await chatFn([
      { role: "system", content: system(symbol) },
      { role: "user", content: JSON.stringify(facts, null, 1) },
    ]);
    const r = reply.parse(JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)));
    if (r.action === "buy" && !r.amount_hbar) return rules("the model asked to buy without an amount");
    return { kind: r.action, amount: r.action === "buy" ? tinybars(r.amount_hbar!) : 0n, reason: r.reason.trim(), source: "llm", note: null };
  } catch (err: any) {
    return rules(`the model did not answer properly (${redactSecret(String(err?.message ?? err), secret).slice(0, 100)}); rules decided`);
  }
}

const walletHbar = async (user: string) => (await publicClient().getBalance({ address: agentEvmAddress(user) as `0x${string}` })) / WEI_PER_TINYBAR;

/** What the wallet already spent in 24 h, for the user's own daily limit. */
const spentToday = (account: string) => {
  const since = new Date(Date.now() - DAY_MS).toISOString();
  return { dca: dcaSpentSince(since, account), all: spentSince(since, account.toLowerCase()) + dcaSpentSince(since, account) };
};

const lastAsk = new Map<string, number>();

const requireWallet = (user: string) => {
  if (!dcaAvailable()) throw new DcaError("DCA needs HBAR payments on Hedera testnet, which this server is not set up for", 503);
  const account = agentAccountId(user);
  if (!account) throw new DcaError("create and fund your agent wallet first (Run task page)", 409);
  return account;
};

const publish = async (d: DcaDecision) => {
  const seq = await publishAudit({ v: 1, ts: new Date().toISOString(), kind: "user-dca", agent: d.account, id: d.id, token: d.token, action: d.kind, amount: d.amount, status: d.status, source: d.source, reason: d.reason.slice(0, 300), txs: d.steps.map((s) => s.hash) });
  return seq === null ? d : patchDecision(d.id, { hcs_sequence: seq });
};

const failure = (id: number, steps: TxStep[], err: any) => {
  if (err instanceof TxRevertedError) steps.push(err.txStep);
  const message = String(err?.message ?? err).slice(0, 300);
  log("warn", "dca: swap failed", { id, error: message });
  return patchDecision(id, { status: "failed", note: message, steps });
};

/** One decision for this user, now: look, choose, check the limits, then buy or wait. */
export async function decide(user: string, symbol: TokenSymbol = "SAUCE", now = Date.now()): Promise<DcaDecision> {
  const token = TOKENS[symbol];
  const account = requireWallet(user);
  return withWalletLock(user, async () => {
    if (now - (lastAsk.get(user) ?? 0) < ASK_EVERY_MS) throw new DcaError("one decision a minute is enough; try again shortly", 429);
    lastAsk.set(user, now);
    const settings = settingsFor(user);
    const llm = await resolvePlannerLlm(user);
    const [balance, prices] = await Promise.all([walletHbar(user), pricesOf(token)]);
    const history = priceHistory(now, token.historyKey);
    const spent = spentToday(account);
    const savings = savingsFor(user, settings.sharePct, now);
    const look = lookFrom(prices, history, spent.dca);
    if (prices.v2 !== null) recordPrice(prices.v2, now, token.historyKey);
    const choice = await choose(balance, look, settings, savings.available, (m) => chat(m, { ...(llm ?? {}), json: true, timeoutMs: 45_000, temperature: 0.1 }), llm?.apiKey, symbol);
    const row = { user_address: user, account, token: symbol, kind: choice.kind, source: choice.source, amount: choice.amount.toString(), reason: choice.reason, note: choice.note };
    if (choice.kind === "hold") return publish(addDecision({ ...row, status: "held" }));

    const { book, policy } = bookAndPolicy(balance, look.signal, { maxBuy: settings.maxBuy, dailyBudget: budgetFor(spent.dca, savings.available) });
    const verdict = checkAction({ kind: "buy", amount: choice.amount }, { book, policy, xsauce: look.health, apyPct: null, nowMs: now, lastMoveMs: lastBuyMs(user) });
    const limit = getLimits(user).dailyLimit;
    const refusals = verdict.allowed ? [] : verdict.reasons;
    if (choice.amount > savings.available) refusals.unshift(`only ${fmt(savings.available)} is set aside from your earnings`);
    if (choice.amount < CEILING.minBuy) refusals.push(`${fmt(choice.amount)} is below the smallest buy of ${fmt(CEILING.minBuy)}`);
    if (limit !== null && spent.all + choice.amount > limit) refusals.push(`this would pass your daily spending limit of ${fmt(limit)}`);
    if (refusals.length) return publish(addDecision({ ...row, status: "refused", note: refusals.join("; ") }));

    // Recorded as running before any money moves, so it already counts against the limits.
    const d = addDecision({ ...row, status: "running" });
    const steps: TxStep[] = [];
    try {
      const key = agentSigningKey(user);
      const linked = await ensureTokenAssociated(account, PrivateKey.fromStringECDSA(key.replace(/^0x/, "")), token.id);
      if (linked) steps.push({ step: `allow ${symbol} (once)`, hash: linked as `0x${string}`, url: `https://hashscan.io/testnet/transaction/${linked}` });
      const quote = await quoteHbarToSauce(choice.amount, longZero(token.id));
      steps.push(await swapHbarForSauce(choice.amount, (quote * BigInt(10_000 - policy.maxSlippageBps)) / 10_000n, signerFor(key), longZero(token.id), symbol));
      return publish(patchDecision(d.id, { status: "executed", steps }));
    } catch (err) {
      // An association alone spends no HBAR on the token, so it must not count as a buy.
      return publish(failure(d.id, steps.filter((s) => !s.step.startsWith("allow ")), err));
    }
  });
}

/** Swaps all of one token back to HBAR in the user's agent wallet, from where the normal withdrawal can take it. */
export async function sellAll(user: string, symbol: TokenSymbol = "SAUCE"): Promise<DcaDecision> {
  const token = TOKENS[symbol];
  const account = requireWallet(user);
  return withWalletLock(user, async () => {
    // The user's CFO keeps its own SAUCE in the same wallet (what it bought to hold, or holds between moves): not savings.
    const inWallet = await heldBy(user, token);
    const cfoOwns = symbol === "SAUCE" ? cfoSauceOf(user) : 0n;
    const held = inWallet > cfoOwns ? inWallet - cfoOwns : 0n;
    if (held <= 0n) throw new DcaError(`your agent wallet holds no ${symbol} of your savings${cfoOwns > 0n ? " (the rest is your CFO's)" : ""}`, 409);
    const quote = await quoteSauceToHbar(held, longZero(token.id));
    const reason = `You sold ${(Number(held) / 10 ** token.decimals).toFixed(4)} ${symbol} for about ${fmt(quote)}.`;
    const d = addDecision({ user_address: user, account, token: symbol, kind: "sell", source: "you", amount: held.toString(), reason, status: "running" });
    const steps: TxStep[] = [];
    try {
      steps.push(...(await swapSauceForHbar(held, (quote * 9_700n) / 10_000n, signerFor(agentSigningKey(user)), longZero(token.id), symbol)));
      return publish(patchDecision(d.id, { status: "executed", steps }));
    } catch (err) {
      return publish(failure(d.id, steps, err));
    }
  });
}

/** What the DCA card shows for one token. Reading it decides nothing and costs nothing. */
export async function view(user: string, symbol: TokenSymbol = "SAUCE") {
  const token = TOKENS[symbol];
  const account = agentAccountId(user);
  const settings = settingsFor(user);
  const [balance, held, prices] = await Promise.all([
    account ? walletHbar(user) : Promise.resolve(null),
    // Only the user's savings: the SAUCE their CFO keeps in the same wallet is shown on the CFO card.
    account ? heldBy(user, token).then((h) => (symbol === "SAUCE" && h > cfoSauceOf(user) ? h - cfoSauceOf(user) : symbol === "SAUCE" ? 0n : h)) : Promise.resolve(0n),
    pricesOf(token),
  ]);
  const bought = account ? spentToday(account).dca : 0n;
  const look = lookFrom(prices, priceHistory(Date.now(), token.historyKey), bought);
  const savings = savingsFor(user, settings.sharePct);
  return {
    available: dcaAvailable(),
    token: symbol,
    tokens: Object.keys(TOKENS),
    accountId: account,
    walletHbar: balance === null ? null : hbar(balance),
    held: Number(held) / 10 ** token.decimals,
    price: look.price,
    safe: look.health.state === "ok",
    safety: look.health.reasons.join("; "),
    vsAveragePct: look.signal.vsAveragePct,
    volatilityPct: look.signal.volatilityPct,
    samples: look.signal.samples,
    samplesNeeded: DCA_MIN_SAMPLES,
    savings: {
      days: SAVINGS_DAYS,
      earnedHbar: hbar(savings.earned),
      setAsideHbar: hbar(savings.setAside),
      savedHbar: hbar(savings.saved),
      availableHbar: hbar(savings.available),
    },
    settings: { maxBuyHbar: hbar(settings.maxBuy), sharePct: settings.sharePct },
    ceiling: { minBuyHbar: hbar(CEILING.minBuy), maxBuyHbar: hbar(CEILING.maxBuy) },
    decisions: listFor(user),
  };
}

/** Called once by the server: clears cut-off buys, and keeps the shared price history filled so nobody waits for it. */
export function startDca() {
  failInterruptedDca();
  if (!dcaAvailable()) return;
  const sample = () => {
    for (const token of Object.values(TOKENS)) {
      pricesOf(token)
        .then((p) => p.v2 !== null && recordPrice(p.v2, Date.now(), token.historyKey))
        .catch((err) => log("warn", "dca: price look failed", { token: token.symbol, error: String(err?.message ?? err).slice(0, 160) }));
    }
  };
  sample();
  setInterval(sample, SAMPLE_EVERY_MS).unref();
}
