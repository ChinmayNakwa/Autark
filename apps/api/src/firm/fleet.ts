import { agentAccountId } from "../agents/wallet.js";
import { config, fleetName } from "../config.js";
import { db } from "../db.js";
import { isCfoEnabled, userLimits } from "../cfo/ctx.js";
import { firmFor, WINDOW_DAYS } from "./firm.js";
import { pendingProposals, refreshProposals } from "./proposals.js";
import { getProfile } from "./profile.js";
import { statusFromBooks } from "./status.js";

/**
 * A user's own fleet: the agents they listed, each with a name under their firm (`<agent>.<handle>.<ENS parent>`), a status
 * from their own books, and the proposals the firm's rules have filed for them. The names are records on the firm's own
 * resolver (see ensName.ts), so they can only be changed by the platform on this firm's behalf, never through another firm.
 */

/** An ENS-safe label for a listing id. */
export const agentLabel = (id: string): string =>
  (id.startsWith("udesk-") ? "desk" : id)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 30) || "agent";

export async function fleetView(user: string) {
  const me = user.toLowerCase();
  refreshProposals(me);
  const f = await firmFor(me);
  const books = statusFromBooks(f.wallet, BigInt(f.totals.spent));
  const profile = getProfile(me);
  const claimed = db.prepare("SELECT name FROM firm_ens WHERE user_address = ?").get(me) as { name: string } | undefined;
  const parent = profile ? fleetName(profile.slug) : null;
  const pending = pendingProposals(me);
  return {
    windowDays: WINDOW_DAYS,
    firmName: claimed?.name ?? parent,
    nameClaimed: Boolean(claimed),
    status: books.status,
    runwayHours: books.runwayHours,
    wallet: f.wallet,
    cfo: { enabled: isCfoEnabled(me), accountId: isCfoEnabled(me) ? agentAccountId(me) : null, limits: isCfoEnabled(me) ? userLimits(me) : null },
    agents: f.listings.map((l) => ({
      id: l.id,
      name: l.name,
      kind: l.kind,
      label: agentLabel(l.id),
      ensName: parent ? `${agentLabel(l.id)}.${parent}` : null,
      status: l.paused ? "paused" : l.verification === "mismatch" ? "failing" : books.status,
      earned: l.earned,
      cost: l.cost,
      sales: l.sales,
      pendingProposals: pending.filter((p) => p.listingId === l.id).length,
    })),
    proposals: pending,
  };
}

/** The records a firm's name carries for its agents: one per agent, with its job and price. Public facts only. */
export function agentTexts(agents: { id: string; kind: string; price: string; verification: string }[], status: string): Record<string, string> {
  const out: Record<string, string> = { "fleet-size": String(agents.length) };
  for (const a of agents) out[`agent:${agentLabel(a.id)}`] = JSON.stringify({ id: a.id, kind: a.kind, price: a.price, verification: a.verification, status });
  return out;
}
export const fleetParent = () => config.ens.parent || "autark.eth";
