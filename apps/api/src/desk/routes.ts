import { requireOperator } from "../auth/operator.js";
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
 * Operator reset: clear pause / insolvency after topping up the desk wallet.
 * POST { "status": "active", "priceBps": 100 } as an owner wallet (or with header x-admin-token).
 */
deskRoutes.post("/status", async (c) => {
  const denied = requireOperator(c);
  if (denied) return denied;
  const body = (await c.req.json().catch(() => ({}))) as { status?: "active" | "paused" | "insolvent"; priceBps?: number; note?: string };
  const next = setDeskState({
    status: body.status ?? "active",
    priceBps: body.priceBps ?? 100,
    note: body.note ?? "operator reset",
  });
  return c.json(next);
});
