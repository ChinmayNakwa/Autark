import { timingSafeEqual } from "node:crypto";
import { Hono } from "hono";
import { deskBooks } from "./books.js";
import { getDeskState, setDeskState } from "./solvency.js";
import { listDeskEvents, hcsExplorerUrl, DESK_AGENT } from "./hcs.js";
import { config } from "../config.js";

export const deskRoutes = new Hono();

/** Firm books: P&L, runway, status, HCS event feed. */
deskRoutes.get("/books", async (c) => c.json(await deskBooks()));

deskRoutes.get("/status", (c) => {
  const state = getDeskState();
  return c.json({
    ...state,
    agent: DESK_AGENT,
    hcsTopic: config.hcs.ledgerTopic || null,
    hcsExplorer: hcsExplorerUrl(),
  });
});

deskRoutes.get("/events", (c) => {
  const limit = Math.min(Number(c.req.query("limit") ?? "50") || 50, 200);
  return c.json({ events: listDeskEvents(limit), hcsExplorer: hcsExplorerUrl() });
});

/**
 * Operator reset (admin token): clear pause / insolvency after topping up the desk wallet.
 * POST { "status": "active", "priceBps": 100 } with header x-admin-token.
 */
deskRoutes.post("/status", async (c) => {
  if (!config.adminToken) return c.json({ error: "ADMIN_TOKEN is not set" }, 503);
  const token = Buffer.from(c.req.header("x-admin-token") ?? "");
  const want = Buffer.from(config.adminToken);
  // Constant-time: the API can be public (a tunnel), and a plain comparison leaks how much of a guess was right.
  if (token.length !== want.length || !timingSafeEqual(token, want)) return c.json({ error: "unauthorized" }, 401);
  const body = (await c.req.json().catch(() => ({}))) as { status?: "active" | "paused" | "insolvent"; priceBps?: number; note?: string };
  const next = setDeskState({
    status: body.status ?? "active",
    priceBps: body.priceBps ?? 100,
    note: body.note ?? "operator reset",
  });
  return c.json(next);
});
