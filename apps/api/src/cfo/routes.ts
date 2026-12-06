import { Hono, type Context } from "hono";
import { agentAccountId, createAgentAccount, AgentWalletError, ensureAgentWallet } from "../agents/wallet.js";
import { decidedBy, requireOperator } from "../auth/operator.js";
import { currentUser } from "../auth/routes.js";
import { config } from "../config.js";
import { cfoAccount } from "./evm.js";
import { CfoCtxError, CfoLimitError, currentCtx, defaultCtx, disableCfoFirm, isCfoEnabled, LIMIT_CEILING, saveCfoFirm, userCtx, userLimits, withCtx, type CfoCtx } from "./ctx.js";
import { approve, armDrill, CfoError, cfoConfigured, DRILLS, gather, propose, reject, tick, type DrillKind, type Picture } from "./engine.js";
import { DCA_MIN_SAMPLES, hbar, tinybars, type Action } from "./model.js";
import { auditExplorerUrl, CFO_AGENT, listDecisions, pendingDecisions } from "./store.js";

/** Autark's own CFO, public to read, operator-only to act. */
export const cfoRoutes = new Hono();
// Autark's routes act as Autark's CFO on purpose, never by falling back to it (see signingCtx).
cfoRoutes.use("*", (_c, next) => withCtx(defaultCtx(), next));
/** A signed-in user's own CFO at /registry/mine/cfo: every route acts only on that user's firm. */
export const myCfoRoutes = new Hono();

/** Runs `fn` as the signed-in user's CFO, or answers why it cannot. */
async function asMine(c: Context, run: (ctx: CfoCtx, me: string) => Promise<unknown> | unknown) {
  const me = currentUser(c);
  if (!me) return c.json({ error: "sign in with your wallet first" }, 401);
  try {
    const ctx = userCtx(me);
    return c.json(safe(await withCtx(ctx, () => run(ctx, me))));
  } catch (err: any) {
    if (err instanceof CfoCtxError || err instanceof CfoLimitError || err instanceof AgentWalletError) return c.json({ error: err.message }, ((err as any).status ?? 400) as 400);
    return fail(c, err);
  }
}

/** JSON with bigints as strings. */
const safe = (v: unknown) => JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x)));


const notConfigured = (c: Context) => c.json({ error: "the CFO has no account (CFO_ACCOUNT_ID / CFO_PRIVATE_KEY)" }, 503);
const fail = (c: Context, err: any) =>
  c.json({ error: String(err?.message ?? err).slice(0, 300) }, err instanceof CfoError ? err.status : 502);

// The overview reads ~10 contracts and two APIs; a short cache keeps a polling page from hammering the relay.
const cache = new Map<string, { at: number; pic: Picture }>();
async function picture(fresh = false): Promise<Picture> {
  const firm = currentCtx().firm;
  const hit = cache.get(firm);
  if (!fresh && hit && Date.now() - hit.at < 20_000) return hit.pic;
  const pic = await gather();
  cache.set(firm, { at: Date.now(), pic });
  return pic;
}

function overview(pic: Picture) {
  const p = pic.policy;
  return {
    agent: currentCtx().isDefault ? CFO_AGENT : currentCtx().agent,
    firm: currentCtx().firm || null,
    accountId: currentCtx().accountId,
    evmAddress: cfoAccount().address,
    network: config.hedera.network,
    auto: currentCtx().auto,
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
    cache.delete(currentCtx().firm);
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
    cache.delete(currentCtx().firm);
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
    cache.delete(currentCtx().firm);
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
    cache.delete(currentCtx().firm);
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

// ---------------------------------------------------------------------------------------------------------------------
// A signed-in user's own CFO (/registry/mine/cfo). It runs on their agent wallet, with their limits, and only they can
// approve what it proposes above their threshold. Nothing here can read or touch another firm's decisions.
// ---------------------------------------------------------------------------------------------------------------------

/** Whether the CFO is on, and what switching it on needs. Never throws for a user who has not enabled it. */
myCfoRoutes.get("/", async (c) => {
  const me = currentUser(c);
  if (!me) return c.json({ error: "sign in with your wallet first" }, 401);
  if (!isCfoEnabled(me)) {
    return c.json({ enabled: false, limits: userLimits(me), ceiling: LIMIT_CEILING, hasAccount: Boolean(agentAccountId(me)) });
  }
  return asMine(c, async (ctx) => {
    const pic = await picture(c.req.query("fresh") === "1");
    return { enabled: true, ceiling: LIMIT_CEILING, ...overview(pic), decisions: listDecisions(30), pending: pendingDecisions(), drills: undefined };
  });
});

/** Switch the CFO on (creating the agent wallet and its Hedera account through the operator if needed) or change its limits. */
myCfoRoutes.put("/settings", async (c) => {
  const me = currentUser(c);
  if (!me) return c.json({ error: "sign in with your wallet first" }, 401);
  const b = (await c.req.json().catch(() => ({}))) as { maxMoveHbar?: number; approveAboveHbar?: number; gasReserveHbar?: number; auto?: boolean };
  try {
    ensureAgentWallet(me);
    await createAgentAccount(me);
    const limits = Object.fromEntries(Object.entries({ maxMoveHbar: b.maxMoveHbar, approveAboveHbar: b.approveAboveHbar, gasReserveHbar: b.gasReserveHbar }).filter(([, v]) => typeof v === "number"));
    saveCfoFirm(me, limits, typeof b.auto === "boolean" ? b.auto : undefined);
    cache.delete(me.toLowerCase());
    return c.json({ ok: true, limits: userLimits(me) });
  } catch (err: any) {
    if (err instanceof CfoLimitError || err instanceof AgentWalletError) return c.json({ error: err.message }, ((err as any).status ?? 400) as 400);
    return fail(c, err);
  }
});

myCfoRoutes.delete("/", (c) => {
  const me = currentUser(c);
  if (!me) return c.json({ error: "sign in with your wallet first" }, 401);
  disableCfoFirm(me);
  return c.json({ ok: true });
});

myCfoRoutes.get("/decisions", (c) =>
  asMine(c, () => ({ decisions: listDecisions(Math.min(Number(c.req.query("limit") ?? "50") || 50, 200)), auditExplorer: auditExplorerUrl() })),
);

myCfoRoutes.post("/tick", (c) =>
  asMine(c, async () => {
    const d = await tick("manual");
    cache.delete(currentCtx().firm);
    return d;
  }),
);

/** { "action": "buy" | "stake" | "unstake" | "top_up" | "sweep", "amount_hbar": 3 | "all", "agent"?: "desk.<handle>.autark.eth", "reason"?: "..." }. top_up and sweep move money to and from the user's own desk only. */
myCfoRoutes.post("/propose", async (c) => {
  const b = (await c.req.json().catch(() => ({}))) as { action?: string; amount_hbar?: number | "all"; agent?: string; reason?: string };
  const amt = typeof b.amount_hbar === "number" && b.amount_hbar > 0 ? tinybars(b.amount_hbar) : null;
  let action: Action;
  if (b.action === "unstake") action = { kind: "unstake", amount: b.amount_hbar === "all" || amt === null ? "all" : amt };
  else if ((b.action === "stake" || b.action === "buy") && amt) action = { kind: b.action, amount: amt };
  else if ((b.action === "top_up" || b.action === "sweep") && amt && b.agent) action = { kind: b.action, agent: b.agent, amount: amt };
  else return c.json({ error: "need action (buy | stake | unstake | top_up | sweep), amount_hbar, and agent for top_up / sweep" }, 400);
  return asMine(c, async (_ctx, me) => {
    const d = await propose(action, (b.reason ?? "manual proposal").slice(0, 200), me.slice(0, 10));
    cache.delete(currentCtx().firm);
    return d;
  });
});

myCfoRoutes.post("/decisions/:id/approve", (c) =>
  asMine(c, async (_ctx, me) => {
    const d = await approve(Number(c.req.param("id")), me.slice(0, 12));
    cache.delete(currentCtx().firm);
    return d;
  }),
);

myCfoRoutes.post("/decisions/:id/reject", (c) => asMine(c, (_ctx, me) => reject(Number(c.req.param("id")), me.slice(0, 12))));
