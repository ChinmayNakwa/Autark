import { config } from "../config.js";
import { db } from "../db.js";
import { log } from "../log.js";

/**
 * The fleet's review queue. The spawn / prune loop never changes a name by itself: it files a proposal, a person
 * approves or cancels it on the Governance page, and only an approved proposal is carried out. Approving re-checks the
 * proposal against the fleet as it is now; one that no longer holds is rejected and nothing is written.
 *
 * Every action that reaches a chain, or is stopped before it, lands in one log: allowed (with its transaction) or
 * rejected (with the reason). With a Bloxchain governed account this queue becomes its request / approve / cancel flow.
 */

db.exec(`
CREATE TABLE IF NOT EXISTS governance_proposals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  summary TEXT NOT NULL,
  reason TEXT NOT NULL,
  plan TEXT NOT NULL,
  status TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  decided_at TEXT,
  decided_by TEXT,
  error TEXT
);
CREATE TABLE IF NOT EXISTS governance_actions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  proposal_id INTEGER,
  name TEXT NOT NULL,
  action TEXT NOT NULL,
  verdict TEXT NOT NULL,
  reason TEXT,
  chain TEXT,
  tx TEXT,
  url TEXT
);
`);

export type ProposalKind = "repoint" | "retire" | "spawn";
export type ProposalStatus = "pending" | "executing" | "executed" | "failed" | "rejected" | "cancelled" | "expired";
const OPEN: ProposalStatus[] = ["pending", "executing"];

export interface RepointPlan {
  /** The listing the name stands for now, and the one it will stand for. */
  from: string | null;
  to: string;
  toPayTo: string;
  toPrice: string;
}
export interface RetirePlan {
  label: string;
  from: string | null;
}
export interface SpawnPlan {
  parent: string;
  label: string;
  serviceId: string;
  /** Moved from the parent into the child's new account, in base units. */
  seed: string;
}
export type Plan = RepointPlan | RetirePlan | SpawnPlan;

export interface Proposal<P extends Plan = Plan> {
  id: number;
  ts: string;
  kind: ProposalKind;
  name: string;
  summary: string;
  reason: string;
  plan: P;
  status: ProposalStatus;
  expiresAt: string;
  decidedAt: string | null;
  decidedBy: string | null;
  error: string | null;
}

type Row = Omit<Proposal, "plan" | "expiresAt" | "decidedAt" | "decidedBy"> & { plan: string; expires_at: string; decided_at: string | null; decided_by: string | null };
const toProposal = (r: Row): Proposal => ({
  id: r.id,
  ts: r.ts,
  kind: r.kind,
  name: r.name,
  summary: r.summary,
  reason: r.reason,
  plan: JSON.parse(r.plan),
  status: r.status,
  expiresAt: r.expires_at,
  decidedAt: r.decided_at,
  decidedBy: r.decided_by,
  error: r.error,
});

export const getProposal = (id: number): Proposal | null => {
  const r = db.prepare("SELECT * FROM governance_proposals WHERE id = ?").get(id) as Row | undefined;
  return r ? toProposal(r) : null;
};
export const listProposals = (limit = 50): Proposal[] =>
  (db.prepare("SELECT * FROM governance_proposals ORDER BY id DESC LIMIT ?").all(limit) as Row[]).map(toProposal);
export const openProposals = (): Proposal[] =>
  (db.prepare("SELECT * FROM governance_proposals WHERE status IN ('pending','executing') ORDER BY id").all() as Row[]).map(toProposal);
/** The newest proposal of a kind, whatever happened to it. */
export const lastProposal = (kind: ProposalKind): Proposal | null => {
  const r = db.prepare("SELECT * FROM governance_proposals WHERE kind = ? ORDER BY id DESC LIMIT 1").get(kind) as Row | undefined;
  return r ? toProposal(r) : null;
};

/**
 * Files a proposal unless one is already open for the same name (one decision per name at a time). Returns the new
 * proposal, or null when one was open.
 */
export function propose<P extends Plan>(p: { kind: ProposalKind; name: string; summary: string; reason: string; plan: P }, nowMs = Date.now()): Proposal<P> | null {
  const insert = db.transaction(() => {
    const open = db.prepare("SELECT id FROM governance_proposals WHERE name = ? AND status IN ('pending','executing')").get(p.name);
    if (open) return null;
    const ts = new Date(nowMs).toISOString();
    const expires = new Date(nowMs + config.fleet.proposalTtlHours * 3_600_000).toISOString();
    const r = db
      .prepare("INSERT INTO governance_proposals (ts, kind, name, summary, reason, plan, status, expires_at) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)")
      .run(ts, p.kind, p.name, p.summary, p.reason, JSON.stringify(p.plan), expires);
    return Number(r.lastInsertRowid);
  });
  const id = insert();
  if (id === null) return null;
  log("info", "governance: proposal filed", { id, kind: p.kind, name: p.name });
  return getProposal(id) as Proposal<P>;
}

function finish(id: number, status: ProposalStatus, by: string | null, error: string | null = null) {
  db.prepare("UPDATE governance_proposals SET status = ?, decided_at = COALESCE(decided_at, ?), decided_by = COALESCE(decided_by, ?), error = ? WHERE id = ?").run(
    status,
    new Date().toISOString(),
    by,
    error,
    id,
  );
}

/** Pending proposals past their time limit can no longer be approved. */
export function expireProposals(nowMs = Date.now()): number {
  return db
    .prepare("UPDATE governance_proposals SET status = 'expired', decided_at = ?, error = 'not decided in time' WHERE status = 'pending' AND expires_at < ?")
    .run(new Date(nowMs).toISOString(), new Date(nowMs).toISOString()).changes;
}

// ---- the action log ------------------------------------------------------------------------------------------------

export interface ActionRow {
  id: number;
  ts: string;
  proposalId: number | null;
  name: string;
  action: string;
  /** held: a Warden request waiting on-chain for the owner. */
  verdict: "allowed" | "rejected" | "held";
  reason: string | null;
  chain: "sepolia" | "hedera" | null;
  tx: string | null;
  url: string | null;
}

export function logAction(a: Omit<ActionRow, "id" | "ts">): void {
  db.prepare("INSERT INTO governance_actions (ts, proposal_id, name, action, verdict, reason, chain, tx, url) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
    new Date().toISOString(),
    a.proposalId,
    a.name,
    a.action,
    a.verdict,
    a.reason,
    a.chain,
    a.tx,
    a.url,
  );
}

export const listActions = (limit = 100): ActionRow[] =>
  (
    db.prepare("SELECT * FROM governance_actions ORDER BY id DESC LIMIT ?").all(limit) as (Omit<ActionRow, "proposalId"> & { proposal_id: number | null })[]
  ).map(({ proposal_id, ...r }) => ({ ...r, proposalId: proposal_id }));

// ---- deciding ------------------------------------------------------------------------------------------------------

/** A proposal that no longer holds when it is approved: nothing was written, and it says why. */
export class Rejection extends Error {}

export class GovernanceError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 = 400,
  ) {
    super(message);
  }
}

/** Carries out one approved proposal: re-checks it, then writes. Throws Rejection when it no longer holds. */
export type Executor = (p: Proposal) => Promise<void>;
const executors = new Map<ProposalKind, Executor>();
export function setExecutor(kind: ProposalKind, fn: Executor | null) {
  if (fn) executors.set(kind, fn);
  else executors.delete(kind);
}

/** Approves a pending proposal and carries it out. Only one approval runs per proposal. */
export async function approveProposal(id: number, by: string, nowMs = Date.now()): Promise<Proposal> {
  const p = getProposal(id);
  if (!p) throw new GovernanceError(`no proposal #${id}`, 404);
  if (p.status !== "pending") throw new GovernanceError(`proposal #${id} is ${p.status}, not pending`, 409);
  if (Date.parse(p.expiresAt) < nowMs) {
    finish(id, "expired", null, "not decided in time");
    throw new GovernanceError(`proposal #${id} expired at ${p.expiresAt}`, 409);
  }
  const exec = executors.get(p.kind);
  if (!exec) throw new GovernanceError(`nothing can carry out a ${p.kind} proposal on this server`, 409);
  // Claimed atomically: a second click (or tab) finds it executing and stops here.
  const claimed = db
    .prepare("UPDATE governance_proposals SET status = 'executing', decided_at = ?, decided_by = ? WHERE id = ? AND status = 'pending'")
    .run(new Date(nowMs).toISOString(), by, id).changes;
  if (!claimed) throw new GovernanceError(`proposal #${id} is already being decided`, 409);
  try {
    await exec(p);
    finish(id, "executed", by);
    log("info", "governance: proposal executed", { id, kind: p.kind, name: p.name, by });
  } catch (err: any) {
    const message = String(err?.message ?? err).slice(0, 300);
    if (err instanceof Rejection) {
      finish(id, "rejected", by, message);
      logAction({ proposalId: id, name: p.name, action: p.kind, verdict: "rejected", reason: message, chain: null, tx: null, url: null });
    } else {
      finish(id, "failed", by, message);
    }
    log("warn", "governance: proposal not carried out", { id, kind: p.kind, name: p.name, error: message });
  }
  return getProposal(id)!;
}

export function cancelProposal(id: number, by: string): Proposal {
  const changed = db
    .prepare("UPDATE governance_proposals SET status = 'cancelled', decided_at = ?, decided_by = ? WHERE id = ? AND status = 'pending'")
    .run(new Date().toISOString(), by, id).changes;
  const p = getProposal(id);
  if (!p) throw new GovernanceError(`no proposal #${id}`, 404);
  if (!changed) throw new GovernanceError(`proposal #${id} is ${p.status}, not pending`, 409);
  logAction({ proposalId: id, name: p.name, action: p.kind, verdict: "rejected", reason: `cancelled by ${by}`, chain: null, tx: null, url: null });
  return p;
}

/** Proposals left executing by a restart did not finish: their outcome is unknown, so they are marked failed. */
export function failInterruptedProposals(): number {
  return db
    .prepare("UPDATE governance_proposals SET status = 'failed', error = 'interrupted by a restart; check the action log before proposing again' WHERE status = 'executing'")
    .run().changes;
}

export const isOpen = (p: Proposal) => OPEN.includes(p.status);
