import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z, ZodError } from "zod";
import { requireOperator } from "../auth/operator.js";
import { currentUser } from "../auth/routes.js";
import { ASSET_SYMBOL, config, EXPLORER_TX, fromUnits } from "../config.js";
import { listWithdrawals } from "../agents/wallet.js";
import { chainInfo, kindOf, listChainsFor } from "../chains/chains.js";
import { chainRoutes } from "../chains/routes.js";
import { isChainService } from "../chains/store.js";
import { listHostedFor } from "../hosted/agents.js";
import { mcpSellerRoutes } from "../mcpseller/routes.js";
import { isMcpService, listMcpFor } from "../mcpseller/servers.js";
import { hostedRoutes } from "../hosted/routes.js";
import { collectSales, sellerPorts } from "../sellers/supervisor.js";
import { firmFor } from "../firm/firm.js";
import { listActivity, logActivity, pendingProposals, refreshProposals } from "../firm/proposals.js";
import { dcaRoutes } from "../dca/routes.js";
import { userWardenRoutes } from "../warden/userWarden.js";
import { userDeskRoutes } from "../desk/userDesk.js";
import { myCfoRoutes } from "../cfo/routes.js";
import { fleetView as myFleetView } from "../firm/fleet.js";
import { firmRoutes } from "../firm/routes.js";
import { ensNameRoutes, firmsRoutes, profileRoutes } from "../firm/profile.js";
import { setLimits } from "../x402/userCap.js";
import { stakeRoutes } from "../stake/routes.js";
import { summariseAttacks } from "./attacks.js";
import { endpointBlockedReason, verifyService } from "./probe.js";
import { groupServices } from "../buyer/catalogue.js";
import { stakeOf } from "../stake/index.js";
import { credibilityCached, credibilityFor, ProofError, proofMessage, submitPayToProof } from "./credibility.js";
import { CATEGORIES, deleteOwnedService, deleteService, explainRank, getService, listByOwner, listLedger, listSales, recentCalls, RegistryError, registerExternal, registerForWallet, reputationFor, searchServices, slug } from "./store.js";
import { ensStatus, fleetView } from "./ens.js";
import { watcherView, watchOnce } from "./watcher.js";
import { deskRoutes } from "../desk/routes.js";
import { governanceRoutes } from "../fleet/routes.js";

export const registry = new Hono();

/** The ENS agent fleet: which listings follow which name, and what was wrong at the last sync. */
registry.get("/ens", (c) => c.json(ensStatus()));
registry.get("/ens/fleet", (c) => c.json(fleetView()));
/** The status watcher: HCS status -> ENS agent-status, with every write it made. */
registry.get("/ens/watcher", (c) => c.json(watcherView()));
registry.post("/ens/watcher/run", async (c) => {
  const denied = requireOperator(c);
  if (denied) return denied;
  if (!config.ens.watch) return c.json({ error: "the watcher is off (needs ENS sync, ENS_ADMIN_KEY and ENS_RESOLVER; ENS_WATCH=0 turns it off)" }, 503);
  try {
    return c.json(await watchOnce());
  } catch (err: any) {
    return c.json({ error: String(err?.message ?? err).slice(0, 300) }, 502);
  }
});

/** Export Desk firm books (Most Profitable): P&L, runway, HCS events. */
registry.route("/desk", deskRoutes);
// The fleet's review queue for spawn / prune proposals, and its allowed vs rejected log.
registry.route("/governance", governanceRoutes);

registry.get("/services", (c) => {
  const { category, maxPrice, sort } = c.req.query();
  if (maxPrice && !/^\d+$/.test(maxPrice)) return c.json({ error: "maxPrice is in USDC smallest units (6 decimals), e.g. 5000 = 0.005 USDC" }, 400);
  return c.json({
    services: searchServices({ category, maxPrice, sort }).map((s) => {
      const cred = credibilityCached(s.id);
      return { ...s, credibility: cred ? { score: cred.score, level: cred.level } : null, chain: chainInfo(s.id), kind: kindOf(s.id) };
    }),
  });
});

registry.get("/services/:id", async (c) => {
  const s = getService(c.req.param("id"));
  if (!s) return c.json({ error: "service not found" }, 404);
  return c.json({ ...s, reputation: reputationFor(s.id), credibility: await credibilityFor(s.id) });
});

registry.get("/services/:id/credibility", async (c) => {
  const s = getService(c.req.param("id"));
  if (!s) return c.json({ error: "service not found" }, 404);
  return c.json({ serviceId: s.id, payTo: s.payTo, proofMessage: proofMessage(s), ...(await credibilityFor(s.id, true)) });
});

/** Proves control of the listing's payTo: body { signature } over the proofMessage, signed by the payTo wallet. */
registry.post("/services/:id/proof", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  if (typeof body.signature !== "string") return c.json({ error: "signature is required" }, 400);
  try {
    await submitPayToProof(c.req.param("id"), body.signature);
    return c.json({ ok: true, credibility: await credibilityFor(c.req.param("id"), true) });
  } catch (err: any) {
    return c.json({ error: err instanceof ProofError ? err.message : "invalid signature" }, err?.message === "service not found" ? 404 : 400);
  }
});

/**
 * Side-by-side view of the sellers that compete for one job: every parameter the buyer ranks on, normalised for charts,
 * and for each neighbouring pair the rule that decided the order. ?category=data[&ids=a,b][&selected=id]
 */
registry.get("/compare", async (c) => {
  const { category, ids, selected } = c.req.query();
  if (!category || !(CATEGORIES as readonly string[]).includes(category)) return c.json({ error: "category must be data, inference or scraping" }, 400);
  const all = searchServices({ category });
  // With a selected seller, compare it only with the sellers the buyer would treat as substitutes (same input and output schema).
  const group = selected ? groupServices(all).find((g) => g.memberIds.includes(selected)) : undefined;
  const wanted = ids ? new Set(ids.split(",")) : group ? new Set(group.memberIds) : null;
  const ranked = all.filter((s) => !wanted || wanted.has(s.id));
  const creds = await Promise.all(ranked.map((s) => credibilityFor(s.id)));
  const stakes = await Promise.all(ranked.map((s) => stakeOf(s.payTo)));
  const prices = ranked.map((s) => Number(s.price));
  const lats = ranked.map((s) => s.reputation.medianLatencyMs).filter((x): x is number => x !== null);
  const [minP, maxP] = [Math.min(...prices), Math.max(...prices)];
  const [minL, maxL] = [Math.min(...lats), Math.max(...lats)];
  const scale = (v: number, lo: number, hi: number) => (hi === lo ? 1 : 1 - (v - lo) / (hi - lo));
  const candidates = ranked.map((s, i) => ({
    rank: i + 1,
    id: s.id,
    name: s.name,
    owner: s.owner,
    payTo: s.payTo,
    price: s.price,
    priceUsdc: fromUnits(s.price),
    verification: s.verification,
    verificationNote: s.verificationNote,
    reputation: s.reputation,
    credibility: creds[i] ?? null,
    stake: stakes[i],
    history: recentCalls(s.id),
    // 0..1, higher is better for the buyer, for radar and bar charts.
    metrics: {
      reputation: s.reputation.score,
      successRate: s.reputation.successRate,
      cheapness: scale(Number(s.price), minP, maxP),
      speed: s.reputation.medianLatencyMs === null ? 0 : scale(s.reputation.medianLatencyMs, minL, maxL),
      credibility: (creds[i]?.score ?? 0) / 100,
      stake: Math.min(1, Number(stakes[i].staked) / 50_000),
    },
  }));
  const decisions = ranked.slice(1).map((s, i) => ({ ahead: ranked[i].id, behind: s.id, ...explainRank(ranked[i], s) }));
  const sel = selected ? ranked.find((s) => s.id === selected) : undefined;
  const selection = sel
    ? sel.id === ranked[0]?.id
      ? { id: sel.id, rank: 1, verdict: `${sel.name} is the buyer's first choice for ${category}.` }
      : { id: sel.id, rank: ranked.indexOf(sel) + 1, verdict: `${ranked[0].name} is tried before ${sel.name}: ${explainRank(ranked[0], sel).detail}.` }
    : null;
  return c.json({
    category,
    scope: group ? `sellers interchangeable with ${selected} (same input and output schema)` : `every ${category} seller`,
    otherInCategory: all.length - ranked.length,
    rules: [
      "Listings whose live 402 contradicts them go last.",
      "Higher reputation wins when scores differ by more than 5 points (time-weighted success rate).",
      "Otherwise the cheaper listing wins.",
      "Same price: higher credibility wins (proofs, stake, wallet history).",
      "Still tied: the faster median latency wins.",
    ],
    candidates,
    decisions,
    selection,
  });
});

const MAX_LISTING_BYTES = 32 * 1024;

registry.post(
  "/services",
  bodyLimit({ maxSize: MAX_LISTING_BYTES, onError: (c) => c.json({ error: `listing too large (max ${MAX_LISTING_BYTES} bytes)` }, 413) }),
  async (c) => {
    try {
      const body = await c.req.json();
      const blocked = typeof body?.endpoint === "string" ? await endpointBlockedReason(body.endpoint) : null;
      if (blocked) return c.json({ error: blocked }, 400);
      const listed = registerExternal(body);
      // The listing is accepted either way; the probe records whether its real 402 matches (see Verification).
      await verifyService(listed);
      return c.json(getService(listed.id), 201);
    } catch (err) {
      if (err instanceof ZodError) return c.json({ error: "invalid listing", issues: err.issues }, 400);
      if (err instanceof RegistryError) return c.json({ error: err.message }, err.status);
      if (err instanceof SyntaxError) return c.json({ error: "body must be valid JSON" }, 400);
      throw err; // anything else is a real failure: app.onError logs it and answers 500
    }
  },
);

// Signed-in sellers (Sell tab): list, update and delete their own listings. payTo is always the signed-in wallet.
const signedIn = (c: Context) => currentUser(c);

registry.get("/mine", (c) => {
  const me = signedIn(c);
  if (!me) return c.json({ error: "sign in with your wallet first" }, 401);
  return c.json({ address: me, services: listByOwner(me).map((s) => ({ ...s, reputation: reputationFor(s.id) })), agents: listHostedFor(me), mcp: listMcpFor(me), chains: listChainsFor(me) });
});

/** The signed-in wallet's own firm: earnings, spend, runway and what needs attention. Read only. */
registry.get("/mine/firm", async (c) => {
  const me = signedIn(c);
  if (!me) return c.json({ error: "sign in with your wallet first" }, 401);
  refreshProposals(me);
  return c.json({ ...(await firmFor(me)), proposals: pendingProposals(me), activity: listActivity(me) });
});

/** The user's own limits, in base units; both fields are required, null clears one. */
const amountOrNull = z.string().regex(/^\d{1,18}$/).nullable();
const limitsInput = z.object({ dailyLimit: amountOrNull, lowBalance: amountOrNull });

registry.put("/mine/firm/limits", bodyLimit({ maxSize: 1024, onError: (c) => c.json({ error: "request too large" }, 413) }), async (c) => {
  const me = signedIn(c);
  if (!me) return c.json({ error: "sign in with your wallet first" }, 401);
  const body = limitsInput.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "dailyLimit and lowBalance must each be null or a whole number of smallest units" }, 400);
  const units = (v: string | null) => (v === null ? null : BigInt(v));
  setLimits(me, { dailyLimit: units(body.data.dailyLimit), lowBalance: units(body.data.lowBalance) });
  const shown = (v: string | null) => (v === null ? "none" : `${fromUnits(v)} ${ASSET_SYMBOL}`);
  logActivity(me, null, "limits", `Daily limit set to ${shown(body.data.dailyLimit)}, low-balance warning to ${shown(body.data.lowBalance)}.`);
  return c.json({ ok: true });
});

registry.route("/mine/firm", firmRoutes);
registry.route("/mine/dca", dcaRoutes);
registry.route("/mine/cfo", myCfoRoutes);
registry.route("/mine/desk", userDeskRoutes);
registry.route("/mine/warden", userWardenRoutes);
registry.get("/mine/fleet", async (c) => {
  const me = currentUser(c);
  if (!me) return c.json({ error: "sign in with your wallet first" }, 401);
  return c.json(await myFleetView(me));
});
registry.route("/mine/profile", profileRoutes);
registry.route("/mine/ens", ensNameRoutes);
registry.route("/firms", firmsRoutes);
registry.route("/mine/llm-agents", hostedRoutes);
registry.route("/mine/mcp-servers", mcpSellerRoutes);
registry.route("/mine/chains", chainRoutes);
registry.route("/stake", stakeRoutes);

registry.post(
  "/mine/services",
  bodyLimit({ maxSize: MAX_LISTING_BYTES, onError: (c) => c.json({ error: `listing too large (max ${MAX_LISTING_BYTES} bytes)` }, 413) }),
  async (c) => {
    const me = signedIn(c);
    if (!me) return c.json({ error: "sign in with your wallet first" }, 401);
    try {
      const body = await c.req.json();
      const blocked = typeof body?.endpoint === "string" ? await endpointBlockedReason(body.endpoint) : null;
      if (blocked) return c.json({ error: blocked }, 400);
      const id = typeof body?.id === "string" ? body.id : typeof body?.name === "string" ? slug(body.name) : "";
      if (id && isChainService(id)) return c.json({ error: `"${id}" is one of your agent chains; edit it with the agent chain form` }, 409);
      if (id && isMcpService(id)) return c.json({ error: `"${id}" is one of your MCP tools; refresh it with the MCP server form` }, 409);
      const listed = registerForWallet(body, me);
      await verifyService(listed);
      return c.json(getService(listed.id), 201);
    } catch (err) {
      if (err instanceof ZodError) return c.json({ error: "invalid listing", issues: err.issues }, 400);
      if (err instanceof RegistryError) return c.json({ error: err.message }, err.status);
      if (err instanceof SyntaxError) return c.json({ error: "body must be valid JSON" }, 400);
      throw err; // anything else is a real failure: app.onError logs it and answers 500
    }
  },
);

registry.delete("/mine/services/:id", (c) => {
  const me = signedIn(c);
  if (!me) return c.json({ error: "sign in with your wallet first" }, 401);
  const result = deleteOwnedService(c.req.param("id"), me);
  if (result === "deleted") return c.json({ ok: true });
  return result === "not_yours" ? c.json({ error: "this listing belongs to another wallet" }, 403) : c.json({ error: "service not found" }, 404);
});

registry.delete("/services/:id", (c) => {
  const denied = requireOperator(c);
  if (denied) return denied;
  return deleteService(c.req.param("id")) ? c.json({ ok: true }) : c.json({ error: "service not found" }, 404);
});

registry.get("/ledger", (c) => {
  const runId = c.req.query("runId");
  const rows = listLedger({ runId, buyer: c.req.query("buyer") }).map((r) => ({
    ...r,
    explorer: r.tx_hash ? EXPLORER_TX + r.tx_hash : null,
    listed_usdc: fromUnits(r.listed),
    asked_usdc: r.asked ? fromUnits(r.asked) : null,
    paid_usdc: fromUnits(r.paid),
  }));
  const charged = rows.filter((r) => r.status === "paid" || r.status === "paid_output_rejected");
  const totalPaid = charged.reduce((acc, r) => acc + BigInt(r.paid), 0n);
  const unconfirmed = rows.filter((r) => r.status === "unconfirmed");
  return c.json({ totalPaid: totalPaid.toString(), totalPaidUsdc: fromUnits(totalPaid), unconfirmedCount: unconfirmed.length, entries: rows });
});

// Money taken back out of agent wallets (outgoing transfers that are not seller payments); scripts/reconcile.ts needs them.
registry.get("/withdrawals", (c) => c.json({ withdrawals: listWithdrawals(c.req.query("buyer")) }));

// Every attack the buyer has stopped so far, by kind (the landing page scoreboard).
registry.get("/attacks", async (c) => {
  // shortcut: replays are counted from the latest 2000 sales only; query sales directly if that ever matters.
  const sales = sellerPorts.size ? await collectSales(listSales(2000), sellerPorts, 2000) : listSales(2000);
  const s = summariseAttacks(sales);
  return c.json({ ...s, notPaidUsdc: fromUnits(s.notPaidUnits) });
});

registry.get("/sales", async (c) => {
  const rows = sellerPorts.size ? await collectSales(listSales(), sellerPorts) : listSales();
  return c.json({
    sales: rows.map((s) => ({ ...s, explorer: s.tx_hash ? EXPLORER_TX + s.tx_hash : null, amount_usdc: fromUnits(s.amount) })),
  });
});
