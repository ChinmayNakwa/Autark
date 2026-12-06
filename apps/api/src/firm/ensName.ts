import { QuotaError, takeQuota } from "../platform/quota.js";
import { TEXT, textCall } from "@autark/ens";
import { config, fleetName } from "../config.js";
import { db } from "../db.js";
import { etherscanTx, writeFleet } from "../fleet/ensWrite.js";
import type { Hex } from "viem";
import { firmChain } from "./ensChain.js";
import { getProfile, publicFirm } from "./profile.js";
import { firmStatus, publishFirmStatus } from "./status.js";
import { agentTexts } from "./fleet.js";

/**
 * A firm's own ENS name, `<handle>.<ENS_PARENT_NAME>`. With ENS_SUBREGISTRY set it is a label in the sub-registry with a
 * resolver of its own (ensChain.ts); without it, records on the fleet's shared resolver. The platform signs every write.
 * Users are NOT given edit rights on the shared resolver: its roles are per record key across all names (verified source:
 * `setText` checks `resource(key)`, and the name in a setter grant is ignored), so a user holding "description" could edit it
 * on desk.autark.eth too. A name per user that the user signs for needs a resolver per user.
 */

db.exec(`
CREATE TABLE IF NOT EXISTS firm_ens (
  user_address TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  grant_tx TEXT,
  claimed_at TEXT NOT NULL,
  refreshed_at TEXT,
  resolver TEXT
);
`);
try {
  db.exec("ALTER TABLE firm_ens ADD COLUMN resolver TEXT");
} catch {
  /* already there */
}

export class EnsNameError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 409 | 503 = 400,
  ) {
    super(message);
  }
}

/** The texts a firm's name carries: what a buyer resolving it needs, drawn from its public page. */
export function firmTexts(slug: string, status = "active"): Record<string, string> | null {
  const f = publicFirm(slug);
  if (!f) return null;
  const base = config.publicBaseUrl.replace(/\/$/, "");
  return {
    [TEXT.description]: `${f.name}: ${f.totals.agents} agent${f.totals.agents === 1 ? "" : "s"} on Autark`,
    [TEXT.url]: `${base}/firms/${slug}`,
    [TEXT.endpointWeb]: `${base}/registry/firms/${slug}`,
    [TEXT.status]: status,
    "agent-listings": JSON.stringify(f.agents.map((a) => ({ id: a.id, name: a.name, kind: a.kind, price: a.price }))),
    ...agentTexts(f.agents, status),
  };
}

const row = (user: string) => db.prepare("SELECT name, grant_tx, claimed_at, refreshed_at, resolver FROM firm_ens WHERE user_address = ?").get(user.toLowerCase()) as { name: string; grant_tx: string | null; claimed_at: string; refreshed_at: string | null; resolver: string | null } | undefined;

export function ensState(user: string) {
  const p = getProfile(user);
  const claimed = row(user);
  return {
    enabled: config.ens.enabled && Boolean(config.ens.adminKey && (config.ens.subregistry || config.ens.resolver)),
    name: claimed?.name ?? (p ? fleetName(p.slug) : null),
    claimed: Boolean(claimed),
    claimTx: claimed?.grant_tx ? etherscanTx(claimed.grant_tx) : null,
    canClaim: Boolean(p?.isPublic),
    resolver: claimed?.resolver || config.ens.resolver || null,
  };
}

/** One chain write per firm at a time: a second click joins the claim already running instead of racing it (same nonce, same label). */
const inFlight = new Map<string, Promise<unknown>>();
function once<T>(user: string, work: () => Promise<T>): Promise<T> {
  const key = user.toLowerCase();
  const running = inFlight.get(key) as Promise<T> | undefined;
  if (running) return running;
  const p = work().finally(() => inFlight.delete(key));
  inFlight.set(key, p);
  return p;
}

/** The user's claim: the platform writes the first records for the name. */
export const claimName = (user: string) => once(user, () => claimNameNow(user));

async function claimNameNow(user: string): Promise<ReturnType<typeof ensState>> {
  if (!ensState(user).enabled) throw new EnsNameError("ENS is not set up on this server", 503);
  const p = getProfile(user);
  if (!p?.isPublic) throw new EnsNameError("make your firm public first: the name points at your public page");
  if (row(user)) return ensState(user);
  // The platform deploys a resolver and writes records for every claim: bounded per day across all firms.
  try {
    takeQuota("ens_claim", user);
  } catch (err) {
    if (err instanceof QuotaError) throw new EnsNameError(err.message, 503);
    throw err;
  }
  const name = fleetName(p.slug);
  const texts = firmTexts(p.slug)!;
  const calls = Object.entries(texts).map(([k, v]) => textCall(name, k, v));
  let hash: string;
  let resolver: string | null = null;
  if (config.ens.subregistry) {
    const made = await firmChain().provision(p.slug, name, user);
    resolver = made.resolver;
    hash = await firmChain().write(made.resolver, calls, `claim ${name}`);
  } else {
    hash = await writeFleet(calls, `claim ${name}`);
  }
  await publishFirmStatus(user, name).catch(() => null);
  db.prepare("INSERT INTO firm_ens (user_address, name, grant_tx, claimed_at, resolver) VALUES (?, ?, ?, ?, ?)").run(user.toLowerCase(), name, hash, new Date().toISOString(), resolver);
  return ensState(user);
}

export const REFRESH_COOLDOWN_MS = 10 * 60_000;

/** Rewrites the name's records from the firm's current page and books. The platform signs and pays; once per cooldown per firm. */
export const refreshRecords = (user: string, now = Date.now()) => once(user, () => refreshNow(user, now));

async function refreshNow(user: string, now: number): Promise<{ name: string; tx: string }> {
  const claimed = row(user);
  if (!claimed) throw new EnsNameError("claim your name first", 409);
  const last = Date.parse(claimed.refreshed_at ?? claimed.claimed_at);
  if (now - last < REFRESH_COOLDOWN_MS) throw new EnsNameError(`records were written ${Math.ceil((now - last) / 60_000)} min ago; try again in ${Math.ceil((REFRESH_COOLDOWN_MS - (now - last)) / 60_000)} min`, 409);
  const p = getProfile(user);
  const texts = p && claimed.name === fleetName(p.slug) ? firmTexts(p.slug, (await firmStatus(user)).status) : null;
  if (!texts) throw new EnsNameError("your handle changed or the page is private: the claimed name no longer matches it", 409);
  const calls = Object.entries(texts).map(([k, v]) => textCall(claimed.name, k, v));
  const hash = claimed.resolver ? await firmChain().write(claimed.resolver as Hex, calls, `refresh ${claimed.name}`) : await writeFleet(calls, `refresh ${claimed.name}`);
  db.prepare("UPDATE firm_ens SET refreshed_at = ? WHERE user_address = ?").run(new Date(now).toISOString(), user.toLowerCase());
  return { name: claimed.name, tx: etherscanTx(hash) };
}
