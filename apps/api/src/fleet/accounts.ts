import { PrivateKey } from "@hiero-ledger/sdk";
import type { Hex, LocalAccount } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { decryptSecret, encryptSecret, secretsConfigured } from "../crypto/secrets.js";
import { db } from "../db.js";
import { createAccountFor, operatorConfigured } from "../hedera/operator.js";

/**
 * Hedera accounts the fleet runs agents from, beyond the built-in sellers' own (whose keys live in apps/api/.env):
 * a spawned child desk's account, or a standby seller's. The operator creates each one; its key is stored encrypted
 * with SECRETS_KEY and never leaves this server.
 */

db.exec(`
CREATE TABLE IF NOT EXISTS fleet_accounts (
  service_id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  kind TEXT NOT NULL,
  parent TEXT,
  account_id TEXT NOT NULL,
  evm TEXT NOT NULL,
  key_enc TEXT NOT NULL,
  created_at TEXT NOT NULL
);
`);
try {
  db.exec("ALTER TABLE fleet_accounts ADD COLUMN owner TEXT");
} catch {
  /* already there */
}

/** "user": a signed-in user's own desk, owned by their address. */
export type FleetAccountKind = "child" | "standby" | "user";

export interface FleetAccount {
  serviceId: string;
  /** The ENS label the agent is (or will be) known by, e.g. desk-2. */
  label: string;
  kind: FleetAccountKind;
  /** For a child: the ENS name of the agent that spawned it. */
  parent: string | null;
  /** For a user's desk: their lower-case address. */
  owner: string | null;
  accountId: string;
  evm: string;
  createdAt: string;
}

type Row = { service_id: string; label: string; kind: FleetAccountKind; parent: string | null; owner: string | null; account_id: string; evm: string; key_enc: string; created_at: string };
const toAccount = (r: Row): FleetAccount => ({
  serviceId: r.service_id,
  label: r.label,
  kind: r.kind,
  parent: r.parent,
  owner: r.owner ?? null,
  accountId: r.account_id,
  evm: r.evm,
  createdAt: r.created_at,
});

const rowOf = (serviceId: string) => db.prepare("SELECT * FROM fleet_accounts WHERE service_id = ?").get(serviceId) as Row | undefined;

export const getFleetAccount = (serviceId: string): FleetAccount | null => {
  const r = rowOf(serviceId);
  return r ? toAccount(r) : null;
};

export const listFleetAccounts = (kind?: FleetAccountKind): FleetAccount[] =>
  (
    (kind
      ? db.prepare("SELECT * FROM fleet_accounts WHERE kind = ? ORDER BY created_at").all(kind)
      : db.prepare("SELECT * FROM fleet_accounts ORDER BY created_at").all()) as Row[]
  ).map(toAccount);

/** The key of a fleet account, as 0x hex. */
export function fleetKey(serviceId: string): Hex {
  const r = rowOf(serviceId);
  if (!r) throw new Error(`no fleet account for ${serviceId}`);
  return decryptSecret(r.key_enc) as Hex;
}

export interface CreateDeps {
  /** Creates the Hedera account for a key (the operator pays); tests swap it. */
  create?: (key: PrivateKey) => Promise<string>;
}

/**
 * A new Hedera account for an agent, created by the operator with the key's EVM address as alias. If the service
 * already has one, that one is returned: an account is never replaced, since its key is the only way to its funds.
 */
export async function createFleetAccount(
  a: { serviceId: string; label: string; kind: FleetAccountKind; parent?: string | null; owner?: string | null },
  deps: CreateDeps = {},
): Promise<FleetAccount> {
  const existing = getFleetAccount(a.serviceId);
  if (existing) return existing;
  if (!secretsConfigured()) throw new Error("SECRETS_KEY is not set, so a fleet account's key cannot be stored");
  if (!deps.create && !operatorConfigured()) throw new Error("HEDERA_OPERATOR_ID / HEDERA_OPERATOR_KEY are not set");
  const hex = generatePrivateKey();
  const evm = privateKeyToAccount(hex).address.toLowerCase();
  const accountId = await (deps.create ?? createAccountFor)(PrivateKey.fromStringECDSA(hex.slice(2)));
  db.prepare(
    "INSERT INTO fleet_accounts (service_id, label, kind, parent, owner, account_id, evm, key_enc, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(a.serviceId, a.label, a.kind, a.parent ?? null, a.owner ?? null, accountId, evm, encryptSecret(hex), new Date().toISOString());
  return getFleetAccount(a.serviceId)!;
}

/** Env names of the built-in sellers' payee keys (the same ones scripts/ens-register.ts signs consents with). */
export const BUILTIN_PAYEE_KEYS: Record<string, string> = {
  "fx-rates": "FX_PRIVATE_KEY",
  "city-info": "CITY_PRIVATE_KEY",
  sentiment: "SENTIMENT_PRIVATE_KEY",
  "shelf-scraper": "SCRAPER_PRIVATE_KEY",
  "hindi-summary": "HINDI_PRIVATE_KEY",
  "travel-brief": "TRAVEL_BRIEF_KEY",
};

/** A key from .env: raw hex, or DER hex whose last 32 bytes are the key. */
function envKey(name: string): Hex | null {
  const v = process.env[name]?.trim();
  if (!v) return null;
  return (/^0x[0-9a-fA-F]{64}$/.test(v) ? v : `0x${v.replace(/^0x/, "").slice(-64)}`) as Hex;
}

/**
 * The signer of a listing's payee, when this server holds that key: it is what signs the payee's ENSIP-28 consent to
 * a name. Null for anyone else's listing. The caller still checks the signer is the payee account's own key.
 */
export function payeeSigner(serviceId: string): LocalAccount | null {
  const fleet = rowOf(serviceId);
  if (fleet) return privateKeyToAccount(decryptSecret(fleet.key_enc) as Hex);
  const env = BUILTIN_PAYEE_KEYS[serviceId];
  const key = env ? envKey(env) : null;
  try {
    return key ? privateKeyToAccount(key) : null;
  } catch {
    return null;
  }
}
