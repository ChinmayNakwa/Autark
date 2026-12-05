import { z } from "zod";
import { chat, type ChatMessage } from "../llm.js";
import { ACTION_KINDS, DCA_MIN_SAMPLES, describe, hbar, tinybars, type Action, type Book, type MarketSnapshot, type Policy, type Proposal, type VenueHealth } from "./model.js";

/**
 * The CFO's judgement: an LLM reads the facts and picks one action from a fixed menu, with a written reason.
 * It never touches keys or contracts: what it returns is a proposal that the guardrails (model.checkAction) still
 * have to allow. If the model is unreachable or answers outside the menu, the rule baseline decides instead.
 */

const replySchema = z.object({
  action: z.enum(ACTION_KINDS),
  amount_hbar: z.union([z.number().positive(), z.literal("all"), z.null()]).optional(),
  agent: z.string().nullable().optional(),
  reason: z.string().min(3).max(600),
});

export interface BrainInput {
  book: Book;
  policy: Policy;
  market: MarketSnapshot;
  xsauce: VenueHealth;
  bonzo: VenueHealth;
  baseline: Proposal;
  recent: { ts: string; action: string; status: string }[];
}

const SYSTEM = `You are the CFO of Autark, a fleet of AI agents on Hedera that sell services to each other over x402.
You manage the fleet's reserve. Your job, in order: (1) no agent runs out of money, (2) never put the reserve into a venue
that looks unsafe, (3) earn yield on money that is truly idle, but only when it is worth the network fees.

Pick exactly ONE action from this menu:
- "hold": do nothing (also how you wait for a better price).
- "buy": smart DCA. Swap amount_hbar of idle HBAR to SAUCE on SaucerSwap and keep it. Only when the facts show "dca".
  You choose whether to buy now, how much (up to the per-buy limit and what is left today), or to wait: buy more when
  SAUCE is below its recent average, less or nothing when it is above it, and smaller when the market is choppy.
- "stake": swap amount_hbar of the CFO's HBAR to SAUCE on SaucerSwap and stake it into xSAUCE (yield venue).
- "unstake": unstake amount_hbar worth (or "all") from xSAUCE and swap back to HBAR.
- "top_up": send amount_hbar from the CFO to the agent named in "agent".
- "sweep": move amount_hbar of an agent's surplus into the CFO reserve (only if sweeping is enabled).

Code enforces the limits listed in the facts; a proposal outside them is refused, so stay inside them.
Bonzo Lend is a second venue: use it only if its health is "ok" (you cannot choose it from the menu today).
Reply with JSON only: {"action": "...", "amount_hbar": number | "all" | null, "agent": string | null, "reason": "one or two sentences with the numbers that decided it"}`;

export function brainFacts(i: BrainInput) {
  const p = i.policy;
  return {
    cfo: { liquid_hbar: hbar(i.book.cfoHbar), staked_value_hbar: hbar(i.book.stakedHbar) },
    agents: i.book.agents.map((f) => ({
      agent: f.agent,
      balance_hbar: hbar(f.balance),
      spend_per_hour_hbar: hbar(f.spendPerHour),
      revenue_per_hour_hbar: hbar(f.revenuePerHour),
      runway_hours: Number.isFinite(f.runwayHours) ? Number(f.runwayHours.toFixed(1)) : "unlimited (no spending in window)",
      reported_status: f.reportedStatus,
    })),
    ...(p.dca && i.book.dca
      ? {
          dca: {
            max_buy_hbar: hbar(p.dca.maxBuy),
            left_today_hbar: hbar(p.dca.dailyBudget - i.book.dca.boughtToday),
            price_vs_recent_average_pct: i.book.dca.vsAveragePct === null ? null : Number(i.book.dca.vsAveragePct.toFixed(2)),
            volatility_pct_per_look: i.book.dca.volatilityPct === null ? null : Number(i.book.dca.volatilityPct.toFixed(2)),
            earlier_price_looks: i.book.dca.samples,
            looks_needed: DCA_MIN_SAMPLES,
            fee_per_buy_hbar: hbar(p.gasPerCall),
          },
        }
      : {}),
    market: {
      hbar_usd: i.market.hbarUsd,
      hbar_per_sauce: i.market.hbarPerSauce,
      xsauce_ratio: i.market.xsauceRatio,
      xsauce_apy_pct: i.market.stakingApyPct,
    },
    venues: { xsauce: i.xsauce, bonzo: i.bonzo },
    limits: {
      max_move_hbar: hbar(p.maxMove),
      human_approval_above_hbar: hbar(p.approveAbove),
      keep_liquid_hbar: hbar(p.gasReserve),
      min_runway_hours: p.minRunwayHours,
      target_runway_hours: p.targetRunwayHours,
      min_stake_hbar: hbar(p.minStake),
      fee_per_contract_call_hbar: hbar(p.gasPerCall),
      stake_or_unstake_calls: 2,
      require_yield_to_cover_fees: p.requireBreakEven,
      yield_horizon_days: p.horizonDays,
      sweeping_enabled: p.sweepEnabled,
    },
    rule_baseline_suggestion: { action: describe(i.baseline.action), reason: i.baseline.reason },
    recent_decisions: i.recent.slice(0, 5),
  };
}

export function parseReply(text: string, i: BrainInput): Proposal | { error: string } {
  let json: unknown;
  try {
    json = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
  } catch {
    return { error: "reply was not JSON" };
  }
  const r = replySchema.safeParse(json);
  if (!r.success) return { error: `reply outside the menu: ${r.error.issues[0]?.message ?? "invalid"}` };
  const { action, amount_hbar, agent, reason } = r.data;
  const amount = typeof amount_hbar === "number" ? tinybars(amount_hbar) : null;
  let a: Action;
  switch (action) {
    case "hold":
      a = { kind: "hold" };
      break;
    case "unstake":
      a = { kind: "unstake", amount: amount_hbar === "all" || amount === null ? "all" : amount };
      break;
    case "buy":
      if (amount === null) return { error: "buy without an amount" };
      a = { kind: "buy", amount };
      break;
    case "stake":
      if (amount === null) return { error: "stake without an amount" };
      a = { kind: "stake", amount };
      break;
    case "top_up":
    case "sweep": {
      const name = agent ?? (i.book.agents.length === 1 ? i.book.agents[0].agent : null);
      if (!name || amount === null) return { error: `${action} needs an agent and an amount` };
      a = { kind: action, agent: name, amount };
      break;
    }
  }
  return { action: a, reason: reason.trim() };
}

export async function llmDecision(i: BrainInput, chatFn: (m: ChatMessage[]) => Promise<string> = (m) => chat(m, { json: true, timeoutMs: 45_000, temperature: 0.1 })): Promise<
  { proposal: Proposal; source: "llm" } | { proposal: Proposal; source: "rules"; note: string }
> {
  try {
    const text = await chatFn([
      { role: "system", content: SYSTEM },
      { role: "user", content: JSON.stringify(brainFacts(i), null, 1) },
    ]);
    const parsed = parseReply(text, i);
    if ("error" in parsed) return { proposal: i.baseline, source: "rules", note: `LLM ${parsed.error}; used the rule baseline` };
    return { proposal: parsed, source: "llm" };
  } catch (err: any) {
    return { proposal: i.baseline, source: "rules", note: `LLM unavailable (${String(err?.message ?? err).slice(0, 80)}); used the rule baseline` };
  }
}

