import { Hono, type Context } from "hono";
import { decidedBy, requireOperator } from "../auth/operator.js";
import { config } from "../config.js";
import { cfoAccount } from "./evm.js";
import { approve, armDrill, CfoError, cfoConfigured, DRILLS, gather, propose, reject, tick, type DrillKind, type Picture } from "./engine.js";
import { DCA_MIN_SAMPLES, hbar, tinybars, type Action } from "./model.js";
import { auditExplorerUrl, CFO_AGENT, listDecisions, pendingDecisions } from "./store.js";

export const cfoRoutes = new Hono();

/** JSON with bigints as strings. */
const safe = (v: unknown) => JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x)));


const notConfigured = (c: Context) => c.json({ error: "the CFO has no account (CFO_ACCOUNT_ID / CFO_PRIVATE_KEY)" }, 503);
const fail = (c: Context, err: any) =>
  c.json({ error: String(err?.message ?? err).slice(0, 300) }, err instanceof CfoError ? err.status : 502);

// The overview reads ~10 contracts and two APIs; a short cache keeps a polling page from hammering the relay.
let cached: { at: number; pic: Picture } | null = null;
async function picture(fresh = false): Promise<Picture> {
  if (!fresh && cached && Date.now() - cached.at < 20_000) return cached.pic;
  const pic = await gather();
  cached = { at: Date.now(), pic };
  return pic;
}

function overview(pic: Picture) {
  const p = pic.policy;
  return {
    agent: CFO_AGENT,
    accountId: config.cfo.accountId,
    evmAddress: cfoAccount().address,
    network: config.hedera.network,
    auto: config.cfo.auto,
    intervalMin: config.cfo.intervalMs / 60_000,
    auditTopic: config.cfo.auditTopic || null,
    auditExplorer: auditExplorerUrl(),
    ledger: pic.ledger,
    data: pic.data,
    positions: {
      liquidHbar: hbar(pic.positions.cfoHbar),
      stakedHbar: hbar(pic.positions.stakedHbar),
      xsauce: Number(pic.positions.xsauce) / 1e6,
      sauceValue: Number(pic.positions.sauceValue) / 1e6,
      valuedBy: pic.positions.valuedBy,
      dcaSauce: Number(pic.positions.dcaSauce) / 1e6,
    },
    dca:
      p.dca && pic.book.dca
        ? {
            maxBuyHbar: hbar(p.dca.maxBuy),
            dailyBudgetHbar: hbar(p.dca.dailyBudget),
            boughtTodayHbar: hbar(pic.book.dca.boughtToday),
            vsAveragePct: pic.book.dca.vsAveragePct,
            volatilityPct: pic.book.dca.volatilityPct,
            samples: pic.book.dca.samples,
            samplesNeeded: DCA_MIN_SAMPLES,
          }
        : null,
    agents: pic.book.agents.map((f) => ({
      agent: f.agent,
      accountId: f.accountId,
      balanceHbar: hbar(f.balance),
      spendPerHourHbar: hbar(f.spendPerHour),
      revenuePerHourHbar: hbar(f.revenuePerHour),
      runwayHours: Number.isFinite(f.runwayHours) ? f.runwayHours : null,
      reportedStatus: f.reportedStatus,
      eventsInWindow: f.eventsInWindow,
    })),
    market: pic.market,
    venues: { xsauce: pic.xsauce, bonzo: pic.bonzo },
    policy: {
      maxMoveHbar: hbar(p.maxMove),
      approveAboveHbar: hbar(p.approveAbove),
      gasReserveHbar: hbar(p.gasReserve),
      minRunwayHours: p.minRunwayHours,
      targetRunwayHours: p.targetRunwayHours,
      cooldownMin: p.cooldownMs / 60_000,
      gasPerCallHbar: hbar(p.gasPerCall),
      requireBreakEven: p.requireBreakEven,
      horizonDays: p.horizonDays,
      sweepEnabled: p.sweepEnabled,
      maxSlippageBps: p.maxSlippageBps,
      maxPriceDeviationPct: config.cfo.maxPriceDeviationPct,
      maxPoolGapPct: config.cfo.maxPoolGapPct,
      maxJumpPct: config.cfo.maxJumpPct,
    },
    drills: DRILLS,
  };
}

/** Everything the CFO page shows: positions, the fleet's runway, venue health, limits, and recent decisions. */
cfoRoutes.get("/", async (c) => {
  if (!cfoConfigured()) return notConfigured(c);
  try {
    const pic = await picture(c.req.query("fresh") === "1");
    return c.json(safe({ ...overview(pic), decisions: listDecisions(30), pending: pendingDecisions() }));
  } catch (err) {
    return fail(c, err);
  }
});

cfoRoutes.get("/decisions", (c) => {
  const limit = Math.min(Number(c.req.query("limit") ?? "50") || 50, 200);
  return c.json(safe({ decisions: listDecisions(limit), auditExplorer: auditExplorerUrl() }));
});

/** Run one decision now (operator). */
cfoRoutes.post("/tick", async (c) => {
  const denied = requireOperator(c);
  if (denied) return denied;
  if (!cfoConfigured()) return notConfigured(c);
  try {
    const d = await tick("manual");
    cached = null;
    return c.json(safe(d));
  } catch (err) {
    return fail(c, err);
  }
});

/** Arm a drill and run a decision on it (operator): { "kind": "hbar_price_split" | "sauce_pool_skew" | "xsauce_ratio_drop" }. */
cfoRoutes.post("/drill", async (c) => {
  const denied = requireOperator(c);
  if (denied) return denied;
  if (!cfoConfigured()) return notConfigured(c);
  const body = (await c.req.json().catch(() => ({}))) as { kind?: string };
  if (!body.kind || !(body.kind in DRILLS)) return c.json({ error: `kind must be one of ${Object.keys(DRILLS).join(", ")}` }, 400);
  armDrill(body.kind as DrillKind);
  try {
    const d = await tick("drill");
    cached = null;
    return c.json(safe(d));
  } catch (err) {
    return fail(c, err);
  }
});

/**
 * A person proposes a move (operator); it goes through the same guardrails as the CFO's own.
 * { "action": "buy" | "stake" | "unstake" | "top_up" | "sweep", "amount_hbar": 3 | "all", "agent"?: "desk.autark.eth", "reason"?: "..." }
 */
cfoRoutes.post("/propose", async (c) => {
  const denied = requireOperator(c);
  if (denied) return denied;
  if (!cfoConfigured()) return notConfigured(c);
  const b = (await c.req.json().catch(() => ({}))) as { action?: string; amount_hbar?: number | "all"; agent?: string; reason?: string; by?: string };
  const amt = typeof b.amount_hbar === "number" && b.amount_hbar > 0 ? tinybars(b.amount_hbar) : null;
  let action: Action;
  if (b.action === "unstake") action = { kind: "unstake", amount: b.amount_hbar === "all" || amt === null ? "all" : amt };
  else if ((b.action === "stake" || b.action === "buy") && amt) action = { kind: b.action, amount: amt };
  else if ((b.action === "top_up" || b.action === "sweep") && amt && b.agent) action = { kind: b.action, agent: b.agent, amount: amt };
  else return c.json({ error: "need action (buy | stake | unstake | top_up | sweep), amount_hbar, and agent for top_up / sweep" }, 400);
  try {
    const d = await propose(action, (b.reason ?? "manual proposal").slice(0, 200), decidedBy(c, b.by, "admin"));
    cached = null;
    return c.json(safe(d));
  } catch (err) {
    return fail(c, err);
  }
});

cfoRoutes.post("/decisions/:id/approve", async (c) => {
  const denied = requireOperator(c);
  if (denied) return denied;
  const by = decidedBy(c, ((await c.req.json().catch(() => ({}))) as { by?: string }).by, "admin");
  try {
    const d = await approve(Number(c.req.param("id")), by.slice(0, 40));
    cached = null;
    return c.json(safe(d));
  } catch (err) {
    return fail(c, err);
  }
});

cfoRoutes.post("/decisions/:id/reject", async (c) => {
  const denied = requireOperator(c);
  if (denied) return denied;
  const by = decidedBy(c, ((await c.req.json().catch(() => ({}))) as { by?: string }).by, "admin");
  try {
    return c.json(safe(await reject(Number(c.req.param("id")), by.slice(0, 40))));
  } catch (err) {
    return fail(c, err);
  }
});
