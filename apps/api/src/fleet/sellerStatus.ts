import type { AgentStatus } from "@autark/core";
import { usdcBalance } from "../agents/wallet.js";
import { config } from "../config.js";
import { db } from "../db.js";
import { publishStatus } from "../desk/hcs.js";
import { BRIEF_ID } from "../sellers/brief.js";
import { ensRows } from "../registry/ens.js";
import { getService } from "../registry/store.js";
import { getFleetAccount } from "./accounts.js";
import { amount } from "./format.js";

/**
 * Each fleet seller's own status, from its own wallet. A seller has no per-job costs, but it pays its own upkeep
 * (its ERC-8004 entry, consent renewals), so below SELLER_FLOOR it cannot keep its name in order and calls itself
 * insolvent. Published to the fleet's HCS topic like the desk's statuses, only when it changes; the watcher then
 * copies it onto the seller's ENS name. Desks (the main one and spawned children) publish their own from their books.
 */

/** What an active seller reports as runway: it spends nothing per job, so its float lasts as long as it is not drained. */
export const SELLER_RUNWAY_HOURS = 24 * 365;

export const sellerStatus = (balance: bigint, floor: bigint): AgentStatus => (balance < floor ? "insolvent" : "active");

/** The last status published under this name, from this server's own copy of the topic. */
export function lastPublishedStatus(agent: string): string | null {
  const r = db.prepare("SELECT payload FROM desk_events WHERE kind = 'status' AND agent = ? ORDER BY id DESC LIMIT 1").get(agent) as
    | { payload: string }
    | undefined;
  if (!r) return null;
  try {
    return (JSON.parse(r.payload) as { status?: string }).status ?? null;
  } catch {
    return null;
  }
}

/** Fleet names whose status a seller's balance decides: every member except the desks. */
export function sellerMembers(): { name: string; serviceId: string; payTo: string }[] {
  return ensRows()
    .filter((r) => r.service_id !== BRIEF_ID && getFleetAccount(r.service_id)?.kind !== "child")
    .map((r) => ({ name: r.name, serviceId: r.service_id, payTo: getService(r.service_id)?.payTo ?? r.pay_to ?? "" }))
    .filter((m) => /^0\.0\.\d+$/.test(m.payTo));
}

export interface SellerStatusDeps {
  balance?: (account: string) => Promise<bigint>;
  publish?: typeof publishStatus;
  floor?: bigint;
}

export interface SellerStatusRun {
  name: string;
  serviceId: string;
  balance: string | null;
  /** The balance for people, e.g. "3.2 HBAR". */
  balanceDisplay: string | null;
  status: AgentStatus | null;
  published: boolean;
  error?: string;
}

/** Reads each seller's balance and publishes its status where it changed. Never throws for one seller. */
export async function publishSellerStatuses(deps: SellerStatusDeps = {}): Promise<SellerStatusRun[]> {
  const balanceOf = deps.balance ?? usdcBalance;
  const publish = deps.publish ?? publishStatus;
  const floor = deps.floor ?? config.fleet.sellerFloor;
  const out: SellerStatusRun[] = [];
  for (const m of sellerMembers()) {
    try {
      const balance = await balanceOf(m.payTo);
      const status = sellerStatus(balance, floor);
      const changed = lastPublishedStatus(m.name) !== status;
      if (changed)
        await publish({ agent: m.name, status, runwayHours: status === "insolvent" ? 0 : SELLER_RUNWAY_HOURS, balanceUnits: balance.toString() });
      out.push({ name: m.name, serviceId: m.serviceId, balance: balance.toString(), balanceDisplay: amount(balance), status, published: changed });
    } catch (err: any) {
      out.push({ name: m.name, serviceId: m.serviceId, balance: null, balanceDisplay: null, status: null, published: false, error: String(err?.message ?? err).slice(0, 160) });
    }
  }
  return out;
}
