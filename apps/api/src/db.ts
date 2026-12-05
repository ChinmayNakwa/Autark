import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * A relative DB_PATH is relative to apps/api, not to wherever the process started: a script run from the repo root
 * must open the API's database. A second, empty copy has no fleet names, and the payer then skips the ENS check.
 */
const API_DIR = fileURLToPath(new URL("..", import.meta.url));
const raw = process.env.DB_PATH || "data/autark.db";
export const DB_FILE = raw === ":memory:" || isAbsolute(raw) ? raw : resolve(API_DIR, raw);
if (DB_FILE !== ":memory:") mkdirSync(dirname(DB_FILE), { recursive: true });

export const db = new Database(DB_FILE);
db.pragma("journal_mode = WAL");

db.exec(`
CREATE TABLE IF NOT EXISTS services (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('data','inference','scraping')),
  endpoint TEXT NOT NULL,
  method TEXT NOT NULL DEFAULT 'GET',
  price TEXT NOT NULL,
  network TEXT NOT NULL,
  asset TEXT NOT NULL,
  pay_to TEXT NOT NULL,
  input_schema TEXT NOT NULL,
  output_schema TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  owner TEXT NOT NULL DEFAULT 'autark',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  verification TEXT NOT NULL DEFAULT 'unchecked',
  verification_note TEXT NOT NULL DEFAULT '',
  verified_at TEXT
);

CREATE TABLE IF NOT EXISTS ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  run_id TEXT,
  buyer TEXT NOT NULL,
  seller TEXT NOT NULL,
  service_id TEXT,
  service_name TEXT NOT NULL,
  endpoint TEXT NOT NULL,
  listed TEXT NOT NULL,
  asked TEXT,
  paid TEXT NOT NULL DEFAULT '0',
  tx_hash TEXT,
  status TEXT NOT NULL,
  reason TEXT,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  auth_from TEXT,
  auth_nonce TEXT,
  valid_before INTEGER,
  signed_at INTEGER
);

CREATE TABLE IF NOT EXISTS sales (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  seller TEXT NOT NULL,
  payer TEXT,
  amount TEXT NOT NULL,
  tx_hash TEXT,
  status TEXT NOT NULL,
  reason TEXT,
  latency_ms INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS nonces (
  key TEXT PRIMARY KEY,
  seller TEXT NOT NULL,
  status TEXT NOT NULL,
  tx_hash TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  ts TEXT NOT NULL,
  task TEXT NOT NULL,
  budget TEXT NOT NULL,
  result TEXT,
  state TEXT,
  owner TEXT,
  finished_at TEXT,
  run_json TEXT
);

-- Sell-tab "LLM agent" listings: the seller's model settings. The API key is stored encrypted (see src/crypto/secrets.ts).
CREATE TABLE IF NOT EXISTS hosted_sellers (
  service_id TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  host TEXT NOT NULL,
  model TEXT NOT NULL,
  system_prompt TEXT NOT NULL,
  api_key_enc TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Sell-tab "MCP server" listings: one row per tool of a seller's MCP server. The bearer token is stored encrypted (see src/crypto/secrets.ts).
CREATE TABLE IF NOT EXISTS mcp_sellers (
  service_id TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  server_id TEXT NOT NULL,
  url TEXT NOT NULL,
  token_enc TEXT,
  tool_name TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  access TEXT NOT NULL DEFAULT 'unknown',
  check_problem TEXT
);

-- Sell-tab "agent chain" listings: the fixed steps (which sellers to hire, in order, and where each input comes from).
CREATE TABLE IF NOT EXISTS chain_sellers (
  service_id TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  steps_json TEXT NOT NULL,
  sub_budget TEXT NOT NULL,
  -- Optional last step that is no seller: the owner's own model writes the answer (host, model, prompt as JSON; key encrypted).
  finish_json TEXT,
  finish_key_enc TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- One row per request a chain handled (or per owner test run): what it paid its suppliers and what the sale brought in.
CREATE TABLE IF NOT EXISTS chain_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  service_id TEXT NOT NULL,
  ts TEXT NOT NULL,
  kind TEXT NOT NULL,
  payer TEXT,
  outcome TEXT NOT NULL,
  steps_paid INTEGER NOT NULL DEFAULT 0,
  steps_cached INTEGER NOT NULL DEFAULT 0,
  cost_units TEXT NOT NULL DEFAULT '0',
  earned_units TEXT NOT NULL DEFAULT '0',
  error TEXT,
  latency_ms INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_chain_runs_service ON chain_runs (service_id, id);

-- Money the user took back out of their agent wallet (outgoing transfers that are not payments to sellers; reconcile subtracts them).
CREATE TABLE IF NOT EXISTS withdrawals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  user_address TEXT NOT NULL,
  agent_address TEXT NOT NULL,
  to_address TEXT NOT NULL,
  amount TEXT NOT NULL,
  tx_hash TEXT,
  status TEXT NOT NULL,
  reason TEXT,
  auth_nonce TEXT,
  valid_before INTEGER,
  signed_at INTEGER
);

-- Wallet sign-in: one-time nonces, sessions (only a hash of the cookie token is stored) and the signed-in users.
CREATE TABLE IF NOT EXISTS auth_nonces (
  nonce TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  address TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

-- Listings that belong to the ENS agent fleet: what the name's records said at the last sync.
CREATE TABLE IF NOT EXISTS ens_names (
  service_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  pay_to TEXT,
  price TEXT,
  endpoint TEXT,
  problems TEXT NOT NULL DEFAULT '[]',
  checked_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  address TEXT PRIMARY KEY,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  agent_address TEXT,
  agent_key_enc TEXT,
  agent_account_id TEXT,
  llm_host TEXT,
  llm_model TEXT,
  llm_key_enc TEXT
);
`);

// Migrate databases created before listings were probed: add the verification columns.
const serviceColumns = (db.prepare("PRAGMA table_info(services)").all() as { name: string }[]).map((c) => c.name);
if (!serviceColumns.includes("verification")) {
  db.exec(`
    ALTER TABLE services ADD COLUMN verification TEXT NOT NULL DEFAULT 'unchecked';
    ALTER TABLE services ADD COLUMN verification_note TEXT NOT NULL DEFAULT '';
    ALTER TABLE services ADD COLUMN verified_at TEXT;
  `);
}

// Rename legacy built-in owner label to autark.
db.exec(`UPDATE services SET owner = 'autark' WHERE owner = 'autark'`);

// Migrate MCP tools listed before the server's read/write hints were kept: "unknown" until the seller refreshes.
const mcpColumns = (db.prepare("PRAGMA table_info(mcp_sellers)").all() as { name: string }[]).map((c) => c.name);
if (!mcpColumns.includes("access")) db.exec("ALTER TABLE mcp_sellers ADD COLUMN access TEXT NOT NULL DEFAULT 'unknown'");
if (!mcpColumns.includes("check_problem")) db.exec("ALTER TABLE mcp_sellers ADD COLUMN check_problem TEXT");

// Migrate users created before they could bring their own planner LLM (Ollama) key.
const userColumns = (db.prepare("PRAGMA table_info(users)").all() as { name: string }[]).map((c) => c.name);
if (!userColumns.includes("llm_key_enc")) {
  db.exec(`
    ALTER TABLE users ADD COLUMN llm_host TEXT;
    ALTER TABLE users ADD COLUMN llm_model TEXT;
    ALTER TABLE users ADD COLUMN llm_key_enc TEXT;
  `);
}

// Migrate chains saved before a chain could finish with the owner's own model.
const chainColumns = (db.prepare("PRAGMA table_info(chain_sellers)").all() as { name: string }[]).map((c) => c.name);
if (!chainColumns.includes("finish_json")) {
  db.exec(`
    ALTER TABLE chain_sellers ADD COLUMN finish_json TEXT;
    ALTER TABLE chain_sellers ADD COLUMN finish_key_enc TEXT;
  `);
}

// Migrate users created before agent wallets had their own Hedera account.
if (!(db.prepare("PRAGMA table_info(users)").all() as { name: string }[]).some((c) => c.name === "agent_account_id")) {
  db.exec("ALTER TABLE users ADD COLUMN agent_account_id TEXT");
}

// Migrate users created before they could set their own spending limit and low-balance warning (base units).
if (!(db.prepare("PRAGMA table_info(users)").all() as { name: string }[]).some((c) => c.name === "daily_limit")) {
  db.exec(`
    ALTER TABLE users ADD COLUMN daily_limit TEXT;
    ALTER TABLE users ADD COLUMN low_balance TEXT;
  `);
}

// A listing its owner paused: hidden from buyers and takes no payment until resumed.
if (!(db.prepare("PRAGMA table_info(services)").all() as { name: string }[]).some((c) => c.name === "paused_at")) {
  db.exec("ALTER TABLE services ADD COLUMN paused_at TEXT");
}

// Changes suggested to a user for their own listings, waiting for (or decided by) them, and the log of what was done.
db.exec(`
CREATE TABLE IF NOT EXISTS proposals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_address TEXT NOT NULL,
  listing_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  params_json TEXT NOT NULL,
  summary TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL,
  decided_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_proposals_user ON proposals (user_address, status, listing_id);
CREATE TABLE IF NOT EXISTS activity (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  user_address TEXT NOT NULL,
  listing_id TEXT,
  action TEXT NOT NULL,
  detail TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_activity_user ON activity (user_address, id);
`);

// Migrate withdrawals made before their authorisation was kept (needed to settle an "unknown" one from the chain).
const withdrawalColumns = (db.prepare("PRAGMA table_info(withdrawals)").all() as { name: string }[]).map((c) => c.name);
if (!withdrawalColumns.includes("auth_nonce")) {
  db.exec(`
    ALTER TABLE withdrawals ADD COLUMN auth_nonce TEXT;
    ALTER TABLE withdrawals ADD COLUMN valid_before INTEGER;
    ALTER TABLE withdrawals ADD COLUMN signed_at INTEGER;
  `);
}

// Migrate databases created before the "unconfirmed" status: drop the old status CHECK and add the authorisation columns.
const ledgerSql = (db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='ledger'").get() as { sql: string }).sql;
if (/CHECK\s*\(status IN/i.test(ledgerSql)) {
  db.exec(`
    BEGIN;
    ALTER TABLE ledger RENAME TO ledger_old;
    CREATE TABLE ledger (
      id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, run_id TEXT, buyer TEXT NOT NULL, seller TEXT NOT NULL,
      service_id TEXT, service_name TEXT NOT NULL, endpoint TEXT NOT NULL, listed TEXT NOT NULL, asked TEXT,
      paid TEXT NOT NULL DEFAULT '0', tx_hash TEXT, status TEXT NOT NULL, reason TEXT, latency_ms INTEGER NOT NULL DEFAULT 0,
      auth_from TEXT, auth_nonce TEXT, valid_before INTEGER, signed_at INTEGER
    );
    INSERT INTO ledger (id,ts,run_id,buyer,seller,service_id,service_name,endpoint,listed,asked,paid,tx_hash,status,reason,latency_ms)
      SELECT id,ts,run_id,buyer,seller,service_id,service_name,endpoint,listed,asked,paid,tx_hash,status,reason,latency_ms FROM ledger_old;
    DROP TABLE ledger_old;
    COMMIT;
  `);
}

// Migrate databases created before runs outlived a restart: add the run's state, owner and whole saved state.
const runColumns = (db.prepare("PRAGMA table_info(runs)").all() as { name: string }[]).map((c) => c.name);
if (!runColumns.includes("run_json")) {
  db.exec(`
    ALTER TABLE runs ADD COLUMN state TEXT;
    ALTER TABLE runs ADD COLUMN owner TEXT;
    ALTER TABLE runs ADD COLUMN finished_at TEXT;
    ALTER TABLE runs ADD COLUMN run_json TEXT;
  `);
}

// Reputation reads every row of a listing on each marketplace request, the spend cap every row of a wallet on each payment,
// and chains count a payer's failed settlements. Created after the ledger rebuild above so they land on the final table.
db.exec(`
CREATE INDEX IF NOT EXISTS idx_ledger_service ON ledger (service_id, id);
CREATE INDEX IF NOT EXISTS idx_ledger_buyer_ts ON ledger (lower(buyer), ts);
CREATE INDEX IF NOT EXISTS idx_sales_seller_payer ON sales (seller, lower(payer));
CREATE INDEX IF NOT EXISTS idx_runs_owner_ts ON runs (owner, ts);
`);
