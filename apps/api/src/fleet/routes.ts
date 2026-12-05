import { timingSafeEqual } from "node:crypto";
import { type Context, Hono } from "hono";
import { config } from "../config.js";
import { db } from "../db.js";
import { listStatusWrites } from "../registry/watcher.js";
import { listFleetAccounts } from "./accounts.js";
import { childName } from "./childDesk.js";
import { etherscanTx } from "./ensWrite.js";
import { GovernanceError, approveProposal, cancelProposal, listActions, listProposals, openProposals } from "./governance.js";
import { governanceEnabled, governanceTick, lastLoopRun } from "./loop.js";
import { amount } from "./format.js";
import { WardenError, decide } from "../warden/account.js";
import { wardenView } from "../warden/view.js";

export const governanceRoutes = new Hono();

const safeEqual = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
function admin(c: Context): Response | null {
  if (!config.adminToken) return c.json({ error: "ADMIN_TOKEN is not set" }, 503);
  if (!safeEqual(c.req.header("x-admin-token") ?? "", config.adminToken)) return c.json({ error: "missing or wrong x-admin-token" }, 401);
  return null;
}
const fail = (c: Context, err: any) =>
  c.json({ error: String(err?.message ?? err).slice(0, 300) }, err instanceof GovernanceError ? err.status : 502);

export interface LogEntry {
  ts: string;
  source: "proposal" | "watcher" | "payment check" | "warden";
  name: string;
  action: string;
  verdict: "allowed" | "rejected" | "held";
  reason: string | null;
  chain: "sepolia" | "hedera" | null;
  url: string | null;
  proposalId: number | null;
}

/**
 * Everything the fleet's governance let through or stopped, newest first: approved proposals' writes and refused or
 * cancelled ones; the watcher's status writes; and payments the ENS check refused before anything was signed.
 */
export function governanceLog(limit = 80): LogEntry[] {
  const proposals: LogEntry[] = listActions(limit).map((a) => ({
    ts: a.ts,
    source: a.action.startsWith("warden: ") ? "warden" : "proposal",
    name: a.name,
    action: a.action.replace(/^warden: /, ""),
    verdict: a.verdict,
    reason: a.reason,
    chain: a.chain,
    url: a.url,
    proposalId: a.proposalId,
  }));
  const watcher: LogEntry[] = listStatusWrites(limit).map((w) => ({
    ts: w.ts,
    source: "watcher",
    name: w.name,
    action: `agent-status ${w.from_status ?? "unset"} → ${w.to_status}`,
    verdict: w.ok === 1 ? "allowed" : "rejected",
    reason: w.ok === 1 ? null : `write failed: ${w.error ?? "unknown"}`,
    chain: "sepolia",
    url: w.tx_hash ? etherscanTx(w.tx_hash) : null,
    proposalId: null,
  }));
  const refusals = (
    db
      .prepare("SELECT ts, service_id, service_name, reason FROM ledger WHERE status = 'refused' AND reason LIKE 'ens:%' ORDER BY id DESC LIMIT ?")
      .all(limit) as { ts: string; service_id: string | null; service_name: string; reason: string }[]
  ).map(
    (r): LogEntry => ({
      ts: r.ts,
      source: "payment check",
      name: r.service_name,
      action: "payment",
      verdict: "rejected",
      reason: r.reason.replace(/^ens:\s*/, ""),
      chain: null,
      url: null,
      proposalId: null,
    }),
  );
  return [...proposals, ...watcher, ...refusals].sort((a, b) => b.ts.localeCompare(a.ts)).slice(0, limit);
}

export function governanceView() {
  const f = config.fleet;
  return {
    enabled: governanceEnabled(),
    adminConfigured: Boolean(config.adminToken),
    parent: config.ens.parent || null,
    settings: {
      sellerFloor: amount(f.sellerFloor),
      pruneAfterMin: f.pruneAfterMin,
      spawnAfterJobs: f.spawnAfterJobs,
      spawnSeed: amount(f.spawnSeed),
      spawnReserve: amount(f.spawnReserve),
      spawnMax: f.spawnMax,
      proposalTtlHours: f.proposalTtlHours,
    },
    lastRun: lastLoopRun(),
    pending: openProposals(),
    proposals: listProposals(30),
    children: listFleetAccounts().map((a) => ({ ...a, name: a.kind === "child" ? childName(a.label) : null })),
    log: governanceLog(),
  };
}

governanceRoutes.get("/", (c) => c.json(governanceView()));

governanceRoutes.post("/run", async (c) => {
  const denied = admin(c);
  if (denied) return denied;
  try {
    return c.json(await governanceTick());
  } catch (err) {
    return fail(c, err);
  }
});

const decider = async (c: Context) => {
  const body = (await c.req.json().catch(() => ({}))) as { by?: string };
  return String(body.by ?? "governance page").slice(0, 40);
};

governanceRoutes.post("/proposals/:id/approve", async (c) => {
  const denied = admin(c);
  if (denied) return denied;
  try {
    return c.json(await approveProposal(Number(c.req.param("id")), await decider(c)));
  } catch (err) {
    return fail(c, err);
  }
});

governanceRoutes.post("/proposals/:id/cancel", async (c) => {
  const denied = admin(c);
  if (denied) return denied;
  try {
    return c.json(cancelProposal(Number(c.req.param("id")), await decider(c)));
  } catch (err) {
    return fail(c, err);
  }
});

// ---- the Warden (Bloxchain governed account) -----------------------------------------------------------------------

governanceRoutes.get("/warden", async (c) => c.json(await wardenView(c.req.query("fresh") === "1")));

for (const decision of ["approve", "cancel"] as const) {
  governanceRoutes.post(`/warden/:txId/${decision}`, async (c) => {
    const denied = admin(c);
    if (denied) return denied;
    const txId = c.req.param("txId");
    if (!/^\d+$/.test(txId)) return c.json({ error: "txId must be a number" }, 400);
    try {
      const out = await decide(BigInt(txId), decision, await decider(c));
      await wardenView(true);
      return c.json({ txId, ...out, url: `https://sepolia.etherscan.io/tx/${out.hash}` });
    } catch (err: any) {
      const status = err instanceof WardenError && /not pending/.test(err.message) ? 409 : 502;
      return c.json({ error: String(err?.shortMessage ?? err?.message ?? err).slice(0, 300) }, status);
    }
  });
}
