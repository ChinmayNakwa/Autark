import type { Context } from "hono";
import { usdcBalance } from "../agents/wallet.js";
import { ASSET, NETWORK, config } from "../config.js";
import { deskPrice, onDeskPriceChange } from "../desk/solvency.js";
import { deskRefund } from "../desk/refund.js";
import { verifyService } from "../registry/probe.js";
import { getService, searchServices, type Service, setListedPrice, upsertService } from "../registry/store.js";
import { BRIEF_ID, briefInput, briefOutput, travelBrief, type BriefDeps } from "../sellers/brief.js";
import { paidRoute } from "../x402/paidRoute.js";
import { SafePayer } from "../x402/safePayer.js";
import { capForWallet } from "../x402/spendCap.js";
import { type FleetAccount, fleetKey, getFleetAccount, listFleetAccounts } from "./accounts.js";

/**
 * A desk spawned by a profitable one: the same desk code under its own ENS name, paid into its own Hedera account,
 * hiring its suppliers from that account, with its own state (price, pause, insolvency) and its own books on HCS.
 */

export const CHILD_OWNER = "fleet";
export const childName = (label: string) => `${label}.${config.ens.parent}`;
export const childPath = (serviceId: string) => `/sellers/d/${serviceId}/brief`;

const isChild = (a: FleetAccount | null): a is FleetAccount => a?.kind === "child";
const isUserDesk = (a: FleetAccount | null): a is FleetAccount => a?.kind === "user";
/** The agent name a desk publishes under: a child's label under the fleet, a user's `desk.<handle>` under the fleet's parent. */
export const deskNameOf = (a: FleetAccount) => (a.kind === "user" ? `${a.label}.${config.ens.parent || "autark.eth"}` : childName(a.label));

/** The listing id of the desk publishing under `agent` (undefined = Autark's main desk), or null if none. */
export function deskServiceId(agent: string | undefined): string | null {
  if (agent === undefined) return BRIEF_ID;
  return listFleetAccounts().find((a) => (a.kind === "child" || a.kind === "user") && deskNameOf(a) === agent)?.serviceId ?? null;
}

// A desk's listing follows its price: buyers refuse a 402 above the listing, so a surge the listing does not show would
// turn every buyer away instead of charging them more.
onDeskPriceChange((agent, price) => {
  const id = deskServiceId(agent);
  if (id) setListedPrice(id, price);
});

/** The child's marketplace listing: the desk's schemas and price rules, paid into the child's account. */
export async function registerChildListing(account: FleetAccount): Promise<Service> {
  const desk = getService(BRIEF_ID);
  const service = upsertService({
    id: account.serviceId,
    name: `Autark Export Desk (${account.label})`,
    category: "inference",
    endpoint: `${config.publicBaseUrl}${childPath(account.serviceId)}`,
    method: "POST",
    price: deskPrice(childName(account.label)).toString(),
    network: NETWORK,
    asset: ASSET,
    payTo: account.accountId,
    inputSchema: briefInput,
    outputSchema: briefOutput,
    description: `${desk?.description ?? "Autark's Export Desk"} Spawned by ${account.parent ?? "the desk"} from its profit.`.slice(0, 500),
    owner: CHILD_OWNER,
  });
  await verifyService(service, { timeoutMs: 20_000 });
  return getService(service.id)!;
}

const payers = new Map<string, SafePayer>();

function childDeps(account: FleetAccount): BriefDeps {
  let payer = payers.get(account.serviceId);
  if (!payer) {
    payer = new SafePayer(fleetKey(account.serviceId), capForWallet(account.accountId), account.accountId);
    payers.set(account.serviceId, payer);
  }
  const p = payer;
  return {
    pay: (...args) => p.call(...args),
    address: account.accountId,
    balance: () => usdcBalance(account.accountId),
    services: () => searchServices(),
    agent: deskNameOf(account),
  };
}

/** POST /sellers/d/:id/brief: a child desk's paid route, built from its stored account like the Sell tab's listings. */
export async function childDeskRoute(c: Context) {
  const id = c.req.param("id") ?? "";
  const account = getFleetAccount(id);
  const service = getService(id);
  const ok = service && ((isChild(account) && service.owner === CHILD_OWNER) || (isUserDesk(account) && service.owner === account.owner));
  if (!account || !service || !ok) return c.json({ error: "no such desk" }, 404);
  const name = deskNameOf(account);
  const route = paidRoute({
    seller: id,
    description: service.description,
    price: () => deskPrice(name),
    payTo: account.accountId,
    inputSchema: briefInput,
    outputSchema: briefOutput,
    // Settled before the desk hires anyone, and a failed job is paid back from the desk's own account.
    settle: "before",
    refund: deskRefund(() => account.accountId, () => fleetKey(account.serviceId)),
    handler: (input: { city: string; amount: number; from: string; hindi?: boolean }) => travelBrief(input, childDeps(account)),
  });
  return route(c);
}
