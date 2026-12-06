import { agentAccountId, usdcBalance } from "../agents/wallet.js";
import { isChainService } from "../chains/store.js";
import { config } from "../config.js";
import { db } from "../db.js";
import { listHostedFor } from "../hosted/agents.js";
import { isMcpService } from "../mcpseller/servers.js";
import { dcaSpentSince } from "../dca/store.js";
import { listByOwner, type Service, spentSince } from "../registry/store.js";
import { DAY_MS, getLimits } from "../x402/userCap.js";

/**
 * A signed-in user's own firm, read only: what their listings earn and cost, what their agent wallet holds, and what
 * deserves attention. Money is in base units of the payment asset throughout.
 */

export const WINDOW_DAYS = 7;
/** Below this many days of spend left in the agent wallet, say so. */
export const LOW_RUNWAY_DAYS = 3;

export interface FirmListing {
  id: string;
  name: string;
  kind: "chain" | "agent" | "mcp" | "external";
  price: bigint;
  verification: string;
  verificationNote: string;
  paused: boolean;
  /** "sales": every settled sale, as this server runs the seller. "autark": only purchases made through Autark. */
  earningsSource: "sales" | "autark";
  sales: number;
  earned: bigint;
  /** What a chain paid the sellers it hired; zero for other kinds. */
  cost: bigint;
}

export interface Advice {
  level: "warn" | "info";
  listingId: string | null;
  text: string;
}

/** Days the balance lasts at the window's average spend; null when nothing was spent or the balance is unknown. */
export function runwayDays(balance: bigint | null, spent: bigint): number | null {
  if (balance === null || spent <= 0n) return null;
  return Number((balance * BigInt(WINDOW_DAYS) * 10n) / spent) / 10;
}

export function adviceFor(f: { hasAccount: boolean; balance: bigint | null; spent: bigint; listings: FirmListing[]; lowBalance?: bigint | null }): Advice[] {
  const out: Advice[] = [];
  const add = (level: Advice["level"], listingId: string | null, text: string) => out.push({ level, listingId, text });
  const days = runwayDays(f.balance, f.spent);
  const chains = f.listings.some((l) => l.kind === "chain");
  if (!f.hasAccount && chains) add("warn", null, "Your chains pay their steps from your agent wallet, which has no account yet. Create and fund it.");
  else if (f.hasAccount && f.balance === 0n && (chains || f.spent > 0n)) add("warn", null, "Your agent wallet is empty, so it cannot pay for anything.");
  else if (days !== null && days < LOW_RUNWAY_DAYS) add("warn", null, `Your agent wallet lasts about ${days} days at last week's spend. Top it up.`);
  if (f.lowBalance != null && f.balance !== null && f.balance < f.lowBalance) add("warn", null, "Your agent wallet is below your warning level. Top it up.");
  for (const l of f.listings) {
    if (l.paused) {
      add("info", l.id, `${l.name} is paused: buyers do not see it and it takes no payment.`);
      continue;
    }
    if (l.verification === "mismatch") add("warn", l.id, `${l.name} failed its check, so buyers may skip it. ${l.verificationNote}`.trim());
    if (l.cost > l.earned) add("warn", l.id, `${l.name} paid more to the sellers it hired than it earned in the last ${WINDOW_DAYS} days. Raise its price or change its steps.`);
    else if (l.sales === 0 && l.earningsSource === "sales") add("info", l.id, `${l.name} had no sales in the last ${WINDOW_DAYS} days.`);
  }
  return out;
}

type Total = { n: bigint; total: bigint };

/** The user's own wallets, lower case: what they pay themselves is not income. */
function ownWallets(user: string): string[] {
  const row = db.prepare("SELECT agent_address, agent_account_id FROM users WHERE address = ?").get(user.toLowerCase()) as
    | { agent_address: string | null; agent_account_id: string | null }
    | undefined;
  return [user, row?.agent_address, row?.agent_account_id].filter((a): a is string => Boolean(a)).map((a) => a.toLowerCase());
}

export const firmListings = (user: string, sinceIso: string): FirmListing[] => listingsOf(listByOwner(user), ownWallets(user), listHostedFor(user), sinceIso);

/** The figures of any set of listings. `own` are wallets whose purchases are not income (none for built-in ones). */
export function listingsOf(services: Service[], own: string[], hosted: Record<string, unknown>, sinceIso: string): FirmListing[] {
  const notOwn = (column: string) => `lower(COALESCE(${column}, '')) NOT IN (${own.map(() => "?").join(",")})`;
  const sold = db
    .prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(CAST(amount AS INTEGER)), 0) AS total FROM sales WHERE seller = ? AND status = 'paid' AND ts >= ? AND ${notOwn("payer")}`)
    .safeIntegers();
  const bought = db
    .prepare(
      `SELECT COUNT(*) AS n, COALESCE(SUM(CAST(paid AS INTEGER)), 0) AS total FROM ledger WHERE service_id = ? AND status IN ('paid','paid_output_rejected') AND ts >= ? AND ${notOwn("buyer")}`,
    )
    .safeIntegers();
  const chainCost = db.prepare("SELECT COALESCE(SUM(CAST(cost_units AS INTEGER)), 0) AS total FROM chain_runs WHERE service_id = ? AND ts >= ?").safeIntegers();
  return services.map((s) => {
    const kind = isChainService(s.id) ? "chain" : isMcpService(s.id) ? "mcp" : hosted[s.id] || s.id.startsWith("udesk-") ? "agent" : "external";
    const here = kind !== "external";
    const got = (here ? sold : bought).get(s.id, sinceIso, ...own) as Total;
    return {
      id: s.id,
      name: s.name,
      kind,
      price: BigInt(s.price),
      verification: s.verification,
      verificationNote: s.verificationNote,
      paused: Boolean(s.paused),
      earningsSource: here ? "sales" : "autark",
      sales: Number(got.n),
      earned: got.total,
      cost: kind === "chain" ? (chainCost.get(s.id, sinceIso) as { total: bigint }).total : 0n,
    };
  });
}

/** What the user's agent wallet paid, or may still have to pay (unconfirmed), since `sinceIso`. */
export function agentSpend(account: string, sinceIso: string): bigint {
  const row = db
    .prepare(
      `SELECT COALESCE(SUM(CAST(CASE WHEN status = 'unconfirmed' THEN COALESCE(asked, '0') ELSE paid END AS INTEGER)), 0) AS total
       FROM ledger WHERE lower(buyer) = ? AND ts >= ? AND status IN ('paid','paid_output_rejected','unconfirmed')`,
    )
    .safeIntegers()
    .get(account.toLowerCase(), sinceIso) as { total: bigint };
  return row.total;
}

export async function firmFor(user: string, deps: { balance?: (a: string) => Promise<bigint>; now?: number } = {}) {
  const now = deps.now ?? Date.now();
  const since = new Date(now - WINDOW_DAYS * 86_400_000).toISOString();
  const limits = getLimits(user);
  const account = agentAccountId(user);
  let balance: bigint | null = null;
  if (account) {
    try {
      balance = await (deps.balance ?? usdcBalance)(account);
    } catch {
      // the mirror node is unreachable: show the rest and leave the balance unknown
    }
  }
  const listings = firmListings(user, since);
  const spent = account ? agentSpend(account, since) : 0n;
  const earned = listings.reduce((sum, l) => sum + l.earned, 0n);
  return {
    windowDays: WINDOW_DAYS,
    wallet: { accountId: account, balance: balance?.toString() ?? null, runwayDays: runwayDays(balance, spent) },
    totals: { earned: earned.toString(), spent: spent.toString(), sales: listings.reduce((n, l) => n + l.sales, 0) },
    limits: {
      dailyLimit: limits.dailyLimit?.toString() ?? null,
      lowBalance: limits.lowBalance?.toString() ?? null,
      spentToday: (account ? spentSince(new Date(now - DAY_MS).toISOString(), account) + dcaSpentSince(new Date(now - DAY_MS).toISOString(), account) : 0n).toString(),
      platform: { limit: config.spendCap.limit.toString(), windowMinutes: Math.round(config.spendCap.windowMs / 60_000) },
    },
    listings: listings.map((l) => ({ ...l, price: l.price.toString(), earned: l.earned.toString(), cost: l.cost.toString() })),
    advice: adviceFor({ hasAccount: Boolean(account), balance, spent, listings, lowBalance: limits.lowBalance }),
  };
}
