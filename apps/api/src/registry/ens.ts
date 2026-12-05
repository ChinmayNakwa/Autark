import { type IdentityOptions, type ResolvedAgent, SEPOLIA_ENS, TEXT, listFleet, readText, resolveAgent } from "@autark/ens";
import { type Hex, type PublicClient, createPublicClient, http } from "viem";
import { hedera as hederaMainnet, hederaTestnet, sepolia } from "viem/chains";
import { config } from "../config.js";
import { db } from "../db.js";
import { log } from "../log.js";
import { workerTick } from "../workers.js";
import { getService, type Service } from "./store.js";

/**
 * The agent fleet on ENS is the source of truth for its members' listings: who gets paid, at what price, at which
 * endpoint. A sync copies each healthy name's records onto the listing it names; a payment to a fleet member is checked
 * against the name's current records first, so repointing a name changes who gets hired and a swapped payee is refused.
 */

type Reader = {
  fleet: (parent: string) => Promise<ResolvedAgent[]>;
  agent: (name: string) => Promise<ResolvedAgent>;
  /** The labels the parent's `agent-fleet` record lists now; without it, the labels of `fleet()`'s names. */
  labels?: (parent: string) => Promise<string[]>;
};

let client: ReturnType<typeof createPublicClient> | null = null;
const sepoliaClient = () => (client ??= createPublicClient({ chain: sepolia, transport: http(config.ens.rpc, { timeout: 15_000 }) }));

let hedera: PublicClient | null = null;
const hederaClient = (): PublicClient =>
  (hedera ??= createPublicClient({
    chain: config.hedera.network === "mainnet" ? hederaMainnet : hederaTestnet,
    transport: http(config.hedera.jsonRpcUrl, { timeout: 15_000 }),
  }) as PublicClient);

/** A Hedera account's EVM address (its key alias) from the mirror node; an account's alias never changes. */
const evmCache = new Map<string, Hex | null>();
export async function payeeEvm(accountId: string): Promise<Hex | null> {
  if (evmCache.has(accountId)) return evmCache.get(accountId)!;
  const res = await fetch(`${config.hedera.mirrorUrl}/accounts/${accountId}`, { signal: AbortSignal.timeout(10_000) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`mirror answered ${res.status} for ${accountId}`);
  const evm = ((await res.json()) as { evm_address?: string | null }).evm_address;
  const v = evm ? (evm.toLowerCase() as Hex) : null;
  evmCache.set(accountId, v);
  return v;
}

/**
 * The payee must have signed its consent to the name (ENSIP-28): a name pointed at an account that never agreed to it
 * cannot be hired. The ERC-8004 entry (ENSIP-25) is checked and shown, not required.
 */
const identity = (): IdentityOptions => ({ payeeEvm, chainClient: hederaClient(), requirePayeeConsent: true });

const defaultReader: Reader = {
  fleet: (parent) => listFleet(sepoliaClient(), parent, { identity: identity() }),
  agent: (name) => resolveAgent(sepoliaClient(), name, { identity: identity() }),
  labels: async (parent) => {
    const raw = await readText(sepoliaClient(), parent, TEXT.fleet);
    const v = raw ? JSON.parse(raw) : [];
    return Array.isArray(v) ? v.filter((l): l is string => typeof l === "string") : [];
  },
};
let reader: Reader = defaultReader;

/** Tests swap in records without a chain. */
export function setEnsReader(r: Reader | null) {
  reader = r ?? defaultReader;
  cache.clear();
  lastFleet = null;
  firstRead = null;
}

export interface EnsRow {
  service_id: string;
  name: string;
  pay_to: string | null;
  price: string | null;
  endpoint: string | null;
  problems: string;
  checked_at: string;
}

export const ensRows = (): EnsRow[] => db.prepare("SELECT * FROM ens_names ORDER BY name").all() as EnsRow[];
const ensRowFor = (serviceId: string) => db.prepare("SELECT * FROM ens_names WHERE service_id = ?").get(serviceId) as EnsRow | undefined;

export interface SyncSummary {
  names: number;
  updated: string[];
  problems: { name: string; problems: string[] }[];
}

type SyncState = { at: string; summary?: SyncSummary; error?: string };
let lastSync: SyncState | null = null;
/** The fleet as the last successful sync read it from Sepolia: what the fleet page shows. */
let lastFleet: { at: string; agents: ResolvedAgent[] } | null = null;
/** The fleet as last read (null before the first sync), for the status watcher. */
export const fleetSnapshot = () => lastFleet;
/** One name's records read now, bypassing every cache. */
export const readAgentNow = (name: string) => reader.agent(name);
/** The fleet's labels as the parent's record lists them now (before a write changes the list). */
export async function readFleetLabels(parent = config.ens.parent): Promise<string[]> {
  if (reader.labels) return reader.labels(parent);
  return (await reader.fleet(parent)).map((a) => a.name.slice(0, a.name.length - parent.length - 1));
}

export const ensStatus = () => ({ enabled: config.ens.enabled, parent: config.ens.parent || null, lastSync, names: ensRows() });

/**
 * Reads the fleet and makes each member's listing follow its records. A name with problems (records that disagree,
 * paused, insolvent) is kept on record with its problems, and payments to its listing are refused until it is fixed.
 */
export async function syncEnsFleet(parent = config.ens.parent): Promise<SyncSummary> {
  const fleet = await reader.fleet(parent);
  lastFleet = { at: new Date().toISOString(), agents: fleet };
  if (reader === defaultReader) await learnAccountIds(fleet);
  const summary: SyncSummary = { names: fleet.length, updated: [], problems: [] };
  const now = new Date().toISOString();
  const seen = new Set<string>();
  const updatedIds: string[] = [];
  for (const a of fleet) {
    const id = a.context?.id;
    if (a.problems.length) summary.problems.push({ name: a.name, problems: a.problems });
    if (!id) continue;
    const service = getService(id);
    if (!service) {
      summary.problems.push({ name: a.name, problems: [`names listing ${id}, which this marketplace does not have`] });
      continue;
    }
    seen.add(id);
    db.prepare(
      `INSERT INTO ens_names (service_id,name,pay_to,price,endpoint,problems,checked_at) VALUES (?,?,?,?,?,?,?)
       ON CONFLICT(service_id) DO UPDATE SET name=excluded.name, pay_to=excluded.pay_to, price=excluded.price, endpoint=excluded.endpoint,
         problems=excluded.problems, checked_at=excluded.checked_at`,
    ).run(id, a.name, a.payTo, a.context?.price ?? null, a.endpoint, JSON.stringify(a.problems), now);
    if (a.problems.length || !a.payTo || !a.endpoint || !a.context) continue;
    if (service.payTo !== a.payTo || service.price !== a.context.price || service.endpoint !== a.endpoint) {
      // The listing follows the name. Its 402 is probed again before it is trusted, like any edited listing.
      db.prepare("UPDATE services SET pay_to = ?, price = ?, endpoint = ?, verification = 'unchecked', verification_note = ? WHERE id = ?").run(
        a.payTo,
        a.context.price,
        a.endpoint,
        `updated from ${a.name}`,
        id,
      );
      summary.updated.push(a.name);
      updatedIds.push(id);
    }
  }
  // Names that left the fleet: their listings no longer follow ENS.
  for (const row of ensRows()) if (!seen.has(row.service_id)) db.prepare("DELETE FROM ens_names WHERE service_id = ?").run(row.service_id);
  cache.clear();
  // Probe the moved listings now: built-ins are otherwise probed only at startup, so a listing moved later would stay
  // unchecked (and unhireable by the desk) until a restart. Our own sellers are probed over loopback. Imported here
  // because probe -> safePayer -> ens would otherwise be a cycle.
  if (updatedIds.length) {
    const { verifyService } = await import("./probe.js");
    await Promise.all(
      updatedIds.map((id) => {
        const s = getService(id);
        return s ? verifyService(s, { timeoutMs: 20_000 }) : undefined;
      }),
    );
  }
  return summary;
}

/**
 * Which listings are fleet members is only known once the fleet has been read. A process that has not read it yet
 * (a script, or the API in its first seconds) reads it before paying anyone, rather than treating every listing as
 * outside the fleet. One read is shared by all payments waiting on it; a failed read is retried by the next payment.
 */
let firstRead: Promise<void> | null = null;
async function knowFleet(): Promise<void> {
  if (!config.ens.enabled || lastFleet) return;
  firstRead ??= syncEnsFleet().then(
    () => undefined,
    (err) => {
      firstRead = null;
      throw err;
    },
  );
  await firstRead;
}

const CACHE_MS = 30_000;
const cache = new Map<string, { at: number; agent: ResolvedAgent }>();

/**
 * Before paying a fleet member: its name's current records must be healthy and name the payee the listing pays.
 * Returns why the payment must not happen, or null. A listing outside the fleet is not checked here. With ENS on, the
 * fleet is read first if this process has not read it yet, so a fresh process cannot skip the check.
 * If Sepolia cannot be read, the records from the last sync decide (they were checked when they were read).
 */
export async function ensRefusal(service: Pick<Service, "id" | "payTo">): Promise<string | null> {
  try {
    await knowFleet();
  } catch (err: any) {
    // Rows from an earlier run still say who is in the fleet; with none, membership is unknown, so nothing is paid.
    if (!ensRows().length) {
      return `ens: the fleet's names could not be read (${String(err?.message ?? err).slice(0, 120)}), so it is unknown whether this listing must match one; nothing was signed`;
    }
  }
  // A name stands for a listing by its id. The stored row needs the listing in this database; a process paying a
  // listing it fetched from elsewhere (a script) has no such row, so the names it just read are checked too.
  const row = ensRowFor(service.id);
  const read = row ? null : (lastFleet?.agents.find((a) => a.context?.id === service.id) ?? null);
  const name = row?.name ?? read?.name;
  if (!name) return null;
  let agent: ResolvedAgent | null = null;
  const hit = cache.get(name);
  if (hit && Date.now() - hit.at < CACHE_MS) agent = hit.agent;
  else {
    try {
      agent = await reader.agent(name);
      cache.set(name, { at: Date.now(), agent });
    } catch (err: any) {
      log("warn", "ens: could not read a fleet name, using the last sync", { name, error: String(err?.message ?? err).slice(0, 160) });
    }
  }
  agent ??= read;
  const problems: string[] = agent ? agent.problems : JSON.parse(row!.problems);
  const payTo = agent ? agent.payTo : row!.pay_to;
  if (problems.length) return `ens: ${name} cannot be hired: ${problems.join("; ")}`;
  if (payTo !== service.payTo) return `ens: ${name} names ${payTo} as its payee, but this listing pays ${service.payTo}; nothing was signed`;
  return null;
}

export interface FleetMember {
  name: string;
  label: string;
  serviceId: string | null;
  serviceName: string | null;
  description: string | null;
  category: string | null;
  /** From the name's records. */
  payTo: string | null;
  price: string | null;
  asset: string | null;
  network: string | null;
  endpoint: string | null;
  mcpEndpoint: string | null;
  status: string | null;
  acceptsAssets: string[];
  problems: string[];
  /** ENSIP-28: the Hedera accounts the name lists, each with whether its own consent verifies. */
  ownedAccounts: { address: string; accountId: string | null; verified: boolean; expiresAt: number | null; reason?: string }[];
  payeeConsented: boolean | null;
  /** ENSIP-25: the agent's ERC-8004 entries, checked from the name and back from the registry. */
  registrations: { agentRegistry: string; agentId: string; ensRecord: boolean; registryNamesThis: boolean | null; owner: string | null; verified: boolean }[];
  /** The marketplace listing the name stands for, and whether it pays who the name says. */
  listing: { payTo: string; price: string; verification: string; follows: boolean } | null;
  sales: { calls: number; paid: string };
}

export interface FleetView {
  enabled: boolean;
  parent: string | null;
  chain: { name: "sepolia"; chainId: number; resolver: string | null; universalResolver: string };
  readAt: string | null;
  lastSync: SyncState | null;
  members: FleetMember[];
  /** Payments to fleet members that the ENS check stopped before anything was signed, newest first. */
  refusals: { id: number; ts: string; serviceId: string | null; serviceName: string; reason: string }[];
}

const assetLabel = (e: { chainId: number | null; address: string | null }) => {
  const chain = e.chainId === 296 ? "Hedera testnet" : e.chainId === 295 ? "Hedera mainnet" : `chain ${e.chainId ?? "?"}`;
  if (!e.address) return `${chain} native`;
  const n = BigInt(e.address);
  return n < 2n ** 64n ? `0.0.${n} on ${chain}` : `${e.address} on ${chain}`;
};

/** The Hedera account id of an owned account's EVM address (for display); filled by the sync, null when not known. */
const idCache = new Map<string, string>();
function accountIdOf(evm: string): string | null {
  const e = evm.toLowerCase();
  if (idCache.has(e)) return idCache.get(e)!;
  for (const [id, v] of evmCache) if (v && v === e) return id;
  return null;
}

async function learnAccountIds(agents: ResolvedAgent[]) {
  const unknown = [...new Set(agents.flatMap((a) => (a.ownedAccounts ?? []).map((o) => o.address.toLowerCase())))].filter((e) => !accountIdOf(e));
  await Promise.all(
    unknown.map(async (e) => {
      try {
        const res = await fetch(`${config.hedera.mirrorUrl}/accounts/${e}`, { signal: AbortSignal.timeout(10_000) });
        const id = res.ok ? ((await res.json()) as { account?: string }).account : undefined;
        if (id) idCache.set(e, id);
      } catch {
        // display only: the address is shown instead
      }
    }),
  );
}

/** The fleet page: each name's records (as of the last sync), the listing it drives, and what the ENS check refused. */
export function fleetView(): FleetView {
  const parent = config.ens.parent || null;
  const sales = new Map(
    (
      db
        .prepare(
          `SELECT service_id, COUNT(*) AS calls, COALESCE(SUM(CAST(paid AS INTEGER)), 0) AS paid FROM ledger
           WHERE status IN ('paid','paid_output_rejected','unconfirmed') GROUP BY service_id`,
        )
        .all() as { service_id: string; calls: number; paid: number }[]
    ).map((r) => [r.service_id, { calls: r.calls, paid: String(r.paid) }]),
  );
  const members: FleetMember[] = (lastFleet?.agents ?? []).map((a) => {
    const id = a.context?.id ?? null;
    const s = id ? getService(id) : null;
    return {
      name: a.name,
      label: parent && a.name.endsWith(`.${parent}`) ? a.name.slice(0, -parent.length - 1) : a.name,
      serviceId: id,
      serviceName: s?.name ?? a.context?.name ?? null,
      description: a.context?.description ?? null,
      category: a.context?.category ?? null,
      payTo: a.payTo,
      price: a.context?.price ?? null,
      asset: a.context?.asset ?? null,
      network: a.context?.network ?? null,
      endpoint: a.endpoint,
      mcpEndpoint: a.mcpEndpoint,
      status: a.status,
      acceptsAssets: (a.paymentPreference ?? []).map(assetLabel),
      problems: a.problems,
      ownedAccounts: (a.ownedAccounts ?? []).map((o) => ({
        address: o.address,
        accountId: accountIdOf(o.address),
        verified: o.verified,
        expiresAt: o.expiresAt,
        ...(o.reason ? { reason: o.reason } : {}),
      })),
      payeeConsented: a.payeeConsented ?? null,
      registrations: (a.registrations ?? []).map((r) => ({
        agentRegistry: r.agentRegistry,
        agentId: r.agentId,
        ensRecord: r.ensRecord,
        registryNamesThis: r.registryNamesThis,
        owner: r.owner,
        verified: r.verified,
      })),
      listing: s ? { payTo: s.payTo, price: s.price, verification: s.verification, follows: s.payTo === a.payTo } : null,
      sales: (id && sales.get(id)) || { calls: 0, paid: "0" },
    };
  });
  const refusals = (
    db
      .prepare("SELECT id, ts, service_id, service_name, reason FROM ledger WHERE status = 'refused' AND reason LIKE 'ens:%' ORDER BY id DESC LIMIT 20")
      .all() as { id: number; ts: string; service_id: string | null; service_name: string; reason: string }[]
  ).map((r) => ({ id: r.id, ts: r.ts, serviceId: r.service_id, serviceName: r.service_name, reason: r.reason }));
  return {
    enabled: config.ens.enabled,
    parent,
    chain: { name: "sepolia", chainId: SEPOLIA_ENS.chainId, resolver: config.ens.resolver || null, universalResolver: SEPOLIA_ENS.universalResolver },
    readAt: lastFleet?.at ?? null,
    lastSync,
    members,
    refusals,
  };
}

let timer: NodeJS.Timeout | null = null;

/** Background sync (every minute by default) while ENS is configured. */
export function startEnsSync(intervalMs = 60_000) {
  if (timer || !config.ens.enabled) return;
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const summary = await syncEnsFleet();
      lastSync = { at: new Date().toISOString(), summary };
      if (summary.updated.length || summary.problems.length) log("info", "ens: fleet synced", { ...summary });
      workerTick("ens");
    } catch (err: any) {
      lastSync = { at: new Date().toISOString(), error: String(err?.message ?? err).slice(0, 200) };
      workerTick("ens", false);
      log("warn", "ens: fleet sync failed", { error: lastSync.error });
    } finally {
      running = false;
    }
  };
  timer = setInterval(tick, intervalMs);
  timer.unref();
  void tick();
}
