import { canonical } from "../buyer/catalogue.js";
import { getChain, isChainService, upsertChain } from "../chains/store.js";
import { ASSET_SYMBOL, fromUnits, MAX_PRICE_UNITS } from "../config.js";
import { db } from "../db.js";
import { BRIEF_ID } from "../sellers/brief.js";
import { allRecentFailed, getService, searchServices, type Service, walletOwner } from "../registry/store.js";
import { firmListings, type FirmListing, WINDOW_DAYS } from "./firm.js";

/**
 * Changes to a user's own listings that wait for that user's approval, and the log of what was done. Nothing here signs
 * or moves money. Suggestions come from plain rules; approving one re-runs the rule first, so a stale one is refused.
 */

export type ProposalKind = "pause" | "price" | "replace_step";

export type Params =
  | { kind: "pause" }
  | { kind: "price"; price: { from: string; to: string }; subBudget: { from: string; to: string } }
  | { kind: "replace_step"; step: number; from: string; to: string };

export interface Suggestion {
  listingId: string;
  params: Params;
  summary: string;
}

export interface Proposal {
  id: number;
  listingId: string;
  kind: ProposalKind;
  summary: string;
  createdAt: string;
}

/** A pause is suggested after this many calls in a row failed. */
export const FAILED_IN_A_ROW = 5;
/** A chain's suggested price leaves this much over what its steps cost, in percent. */
export const MARGIN_PERCENT = 20n;
/** A suggestion the user decided is not made again for this long. */
export const QUIET_MS = 7 * 86_400_000;

const money = (units: bigint | string) => `${fromUnits(units)} ${ASSET_SYMBOL}`;

const usable = (s: Service | undefined): boolean => Boolean(s && !s.paused && s.verification !== "mismatch");

/** What a chain needs: a stand-in for a step that cannot be hired, otherwise a price that covers its steps. */
function chainSuggestions(listing: FirmListing): Suggestion[] {
  const chain = getChain(listing.id);
  if (!chain) return [];
  const steps = chain.steps.map((s) => getService(s.serviceId));
  const broken = chain.steps.flatMap((step, i): Suggestion[] => {
    const now = steps[i];
    if (usable(now)) return [];
    const others = steps.reduce((sum, s, j) => (j === i || !s ? sum : sum + BigInt(s.price)), 0n);
    // Same job (same category and schemas), checked, not a chain, not an MCP tool, and affordable within the sub-budget.
    const stand = searchServices().find(
      (s) =>
        s.id !== step.serviceId &&
        s.verification === "verified" &&
        !s.access &&
        s.id !== BRIEF_ID &&
        !isChainService(s.id) &&
        canonical([s.category, s.inputSchema, s.outputSchema]) === step.key &&
        others + BigInt(s.price) <= chain.subBudget,
    );
    if (!stand) return [];
    const why = !now ? "is no longer listed" : now.paused ? "is paused" : "failed its check";
    return [
      {
        listingId: listing.id,
        params: { kind: "replace_step", step: i + 1, from: step.serviceId, to: stand.id },
        summary: `Step ${i + 1} of ${listing.name}: ${now?.name ?? step.serviceId} ${why}. Hire ${stand.name} instead, at ${money(stand.price)} a call.`,
      },
    ];
  });
  if (broken.length || !steps.every(usable)) return broken;

  const cost = (steps as Service[]).reduce((sum, s) => sum + BigInt(s.price), 0n);
  const floor = (cost * (100n + MARGIN_PERCENT) + 99n) / 100n;
  const price = listing.price;
  const overBudget = cost > chain.subBudget;
  if (!overBudget && !(listing.cost > listing.earned && price < floor)) return [];
  const to = floor > price ? floor : price;
  const subBudget = cost > chain.subBudget ? cost : chain.subBudget;
  if (to > MAX_PRICE_UNITS || (to === price && subBudget === chain.subBudget)) return [];
  const why = overBudget
    ? `${listing.name}'s steps now cost ${money(cost)} a call, more than the ${money(chain.subBudget)} it may spend, so calls fail.`
    : `${listing.name} paid more than it earned in the last ${WINDOW_DAYS} days.`;
  const changes = [
    to === price ? "" : `raise its price from ${money(price)} to ${money(to)}`,
    subBudget === chain.subBudget ? "" : `let it spend up to ${money(subBudget)} a call (now ${money(chain.subBudget)})`,
  ].filter(Boolean);
  const text = changes.join(" and ");
  return [
    {
      listingId: listing.id,
      params: { kind: "price", price: { from: price.toString(), to: to.toString() }, subBudget: { from: chain.subBudget.toString(), to: subBudget.toString() } },
      summary: `${why} ${text[0].toUpperCase()}${text.slice(1)}.`,
    },
  ];
}

/** What the rules suggest right now for this user's listings. Reads only. */
export function suggest(user: string, now = Date.now()): Suggestion[] {
  const since = new Date(now - WINDOW_DAYS * 86_400_000).toISOString();
  return firmListings(user, since).flatMap((l): Suggestion[] => {
    if (l.paused) return [];
    const mismatch = l.verification === "mismatch";
    if (mismatch || allRecentFailed(l.id, FAILED_IN_A_ROW)) {
      const why = mismatch ? "failed its check" : `failed its last ${FAILED_IN_A_ROW} calls`;
      return [{ listingId: l.id, params: { kind: "pause" }, summary: `${l.name} ${why}. Pause it until it is fixed.` }];
    }
    return l.kind === "chain" ? chainSuggestions(l) : [];
  });
}

const keyOf = (listingId: string, params: Params) => `${listingId}|${canonical(params)}`;

interface Row {
  id: number;
  user_address: string;
  listing_id: string;
  kind: ProposalKind;
  params_json: string;
  summary: string;
  status: string;
  created_at: string;
  decided_at: string | null;
}

const toProposal = (r: Row): Proposal => ({ id: r.id, listingId: r.listing_id, kind: r.kind, summary: r.summary, createdAt: r.created_at });

export function logActivity(user: string, listingId: string | null, action: string, detail: string, now = Date.now()) {
  db.prepare("INSERT INTO activity (ts, user_address, listing_id, action, detail) VALUES (?,?,?,?,?)").run(new Date(now).toISOString(), user.toLowerCase(), listingId, action, detail);
}

export function listActivity(user: string, limit = 30) {
  return db
    .prepare("SELECT id, ts, listing_id AS listingId, action, detail FROM activity WHERE user_address = ? ORDER BY id DESC LIMIT ?")
    .all(user.toLowerCase(), limit) as { id: number; ts: string; listingId: string | null; action: string; detail: string }[];
}

export const pendingProposals = (user: string): Proposal[] =>
  (db.prepare("SELECT * FROM proposals WHERE user_address = ? AND status = 'pending' ORDER BY id").all(user.toLowerCase()) as Row[]).map(toProposal);

const decide = (id: number, status: "approved" | "rejected" | "withdrawn", now: number) =>
  db.prepare("UPDATE proposals SET status = ?, decided_at = ? WHERE id = ?").run(status, new Date(now).toISOString(), id);

/** Brings the pending list in line with the rules: adds what is new, withdraws what no longer holds. */
export const refreshProposals = db.transaction((user: string, now: number = Date.now()) => {
  const me = user.toLowerCase();
  const wanted = new Map(suggest(me, now).map((s) => [keyOf(s.listingId, s.params), s]));
  const recent = db
    .prepare("SELECT * FROM proposals WHERE user_address = ? AND (status = 'pending' OR (status IN ('approved','rejected') AND decided_at > ?))")
    .all(me, new Date(now - QUIET_MS).toISOString()) as Row[];
  for (const r of recent) {
    const key = keyOf(r.listing_id, JSON.parse(r.params_json));
    if (r.status === "pending" && !wanted.has(key)) {
      decide(r.id, "withdrawn", now);
      logActivity(me, r.listing_id, "withdrawn", `No longer applies: ${r.summary}`, now);
    } else wanted.delete(key);
  }
  for (const s of wanted.values()) {
    db.prepare("INSERT INTO proposals (user_address, listing_id, kind, params_json, summary, created_at) VALUES (?,?,?,?,?,?)").run(
      me,
      s.listingId,
      s.params.kind,
      JSON.stringify(s.params),
      s.summary,
      new Date(now).toISOString(),
    );
    logActivity(me, s.listingId, "proposed", s.summary, now);
  }
});

export class ProposalError extends Error {
  constructor(
    message: string,
    readonly status: 404 | 409 = 409,
  ) {
    super(message);
  }
}

const owned = (user: string, listingId: string): Service => {
  const s = getService(listingId);
  if (!s || s.owner !== walletOwner(user)) throw new ProposalError("you have no listing with that id", 404);
  return s;
};

/** The owner pauses or resumes one of their listings. */
export function setPaused(user: string, listingId: string, paused: boolean, now = Date.now()) {
  const s = owned(user, listingId);
  if (Boolean(s.paused) === paused) return;
  db.prepare("UPDATE services SET paused_at = ? WHERE id = ?").run(paused ? new Date(now).toISOString() : null, listingId);
  logActivity(user, listingId, paused ? "paused" : "resumed", `${paused ? "Paused" : "Resumed"} ${s.name}.`, now);
}

function apply(user: string, listingId: string, p: Params, now: number) {
  if (p.kind === "pause") return setPaused(user, listingId, true, now);
  const chain = getChain(listingId);
  if (!chain) throw new ProposalError("that listing is no longer a chain");
  if (p.kind === "price") {
    // The price column only: re-saving the listing would reset its check, and a chain's 402 is built from this row.
    db.prepare("UPDATE services SET price = ? WHERE id = ?").run(p.price.to, listingId);
    upsertChain({ ...chain, subBudget: BigInt(p.subBudget.to) });
  } else {
    upsertChain({ ...chain, steps: chain.steps.map((s, i) => (i === p.step - 1 ? { ...s, serviceId: p.to } : s)) });
  }
}

/**
 * Approve or reject one pending proposal of this user. An approval applies only what the rules still suggest, word for
 * word the same change, so nothing is applied to a listing that has moved on since the user read it.
 */
export function decideProposal(user: string, id: number, approve: boolean, now = Date.now()) {
  const me = user.toLowerCase();
  const stale = db.transaction(() => {
    const r = db.prepare("SELECT * FROM proposals WHERE id = ? AND user_address = ?").get(id, me) as Row | undefined;
    if (!r) throw new ProposalError("no such proposal", 404);
    if (r.status !== "pending") throw new ProposalError(`that proposal was already ${r.status}`);
    if (!approve) {
      decide(id, "rejected", now);
      logActivity(me, r.listing_id, "rejected", `Rejected: ${r.summary}`, now);
      return false;
    }
    const params = JSON.parse(r.params_json) as Params;
    const key = keyOf(r.listing_id, params);
    if (!suggest(me, now).some((s) => keyOf(s.listingId, s.params) === key)) {
      decide(id, "withdrawn", now);
      logActivity(me, r.listing_id, "withdrawn", `No longer applies: ${r.summary}`, now);
      return true;
    }
    apply(me, r.listing_id, params, now);
    decide(id, "approved", now);
    logActivity(me, r.listing_id, "approved", `Approved: ${r.summary}`, now);
    return false;
  })();
  // Thrown after the transaction, so the withdrawal is kept.
  if (stale) throw new ProposalError("things changed since this was suggested, so nothing was applied");
}
