import type Database from "better-sqlite3";
import { copyFileSync, existsSync } from "node:fs";

/**
 * Schema changes, applied in order, each inside one transaction. The `schema_version` table records which ones ran, so a
 * step never runs twice and a failed step rolls back and stops the boot instead of leaving a half-changed database.
 *
 * Rules for adding one: append to MIGRATIONS (never edit or reorder an existing step), and give it the next number.
 * The older steps also check what the table already looks like, because databases made before this table existed carry
 * some of those changes already; they are stamped as done after running the same checks once.
 */

type Db = Database.Database;
export interface Migration {
  version: number;
  name: string;
  up: (db: Db) => void;
  /** True when the step is about to rewrite data worth a safety copy of the database file first. */
  backupFirst?: (db: Db) => boolean;
}

const columns = (db: Db, table: string) => (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
const hasColumn = (db: Db, table: string, column: string) => columns(db, table).includes(column);

const ledgerHasCheck = (db: Db) => /CHECK\s*\(status IN/i.test((db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='ledger'").get() as { sql: string }).sql);

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: "baseline tables",
    up: (db) => db.exec(`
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
`),
  },
  {
    version: 2,
    name: "services: verification columns",
    up: (db) => {
      if (hasColumn(db, "services", "verification")) return;
      db.exec(`
        ALTER TABLE services ADD COLUMN verification TEXT NOT NULL DEFAULT 'unchecked';
        ALTER TABLE services ADD COLUMN verification_note TEXT NOT NULL DEFAULT '';
        ALTER TABLE services ADD COLUMN verified_at TEXT;
      `);
    },
  },
  { version: 3, name: "reserved", up: () => {} },
  {
    version: 4,
    name: "mcp_sellers: access hint and check problem",
    up: (db) => {
      if (!hasColumn(db, "mcp_sellers", "access")) db.exec("ALTER TABLE mcp_sellers ADD COLUMN access TEXT NOT NULL DEFAULT 'unknown'");
      if (!hasColumn(db, "mcp_sellers", "check_problem")) db.exec("ALTER TABLE mcp_sellers ADD COLUMN check_problem TEXT");
    },
  },
  {
    version: 5,
    name: "users: own planner LLM",
    up: (db) => {
      if (hasColumn(db, "users", "llm_key_enc")) return;
      db.exec(`
        ALTER TABLE users ADD COLUMN llm_host TEXT;
        ALTER TABLE users ADD COLUMN llm_model TEXT;
        ALTER TABLE users ADD COLUMN llm_key_enc TEXT;
      `);
    },
  },
  {
    version: 6,
    name: "chain_sellers: owner-model finish step",
    up: (db) => {
      if (hasColumn(db, "chain_sellers", "finish_json")) return;
      db.exec(`
        ALTER TABLE chain_sellers ADD COLUMN finish_json TEXT;
        ALTER TABLE chain_sellers ADD COLUMN finish_key_enc TEXT;
      `);
    },
  },
  {
    version: 7,
    name: "users: agent Hedera account",
    up: (db) => {
      if (!hasColumn(db, "users", "agent_account_id")) db.exec("ALTER TABLE users ADD COLUMN agent_account_id TEXT");
    },
  },
  {
    version: 8,
    name: "users: daily limit and low-balance warning",
    up: (db) => {
      if (hasColumn(db, "users", "daily_limit")) return;
      db.exec(`
        ALTER TABLE users ADD COLUMN daily_limit TEXT;
        ALTER TABLE users ADD COLUMN low_balance TEXT;
      `);
    },
  },
  {
    version: 9,
    name: "services: paused_at",
    up: (db) => {
      if (!hasColumn(db, "services", "paused_at")) db.exec("ALTER TABLE services ADD COLUMN paused_at TEXT");
    },
  },
  {
    version: 10,
    name: "proposals and activity log",
    up: (db) =>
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
      `),
  },
  {
    version: 11,
    name: "withdrawals: keep the authorisation",
    up: (db) => {
      if (hasColumn(db, "withdrawals", "auth_nonce")) return;
      db.exec(`
        ALTER TABLE withdrawals ADD COLUMN auth_nonce TEXT;
        ALTER TABLE withdrawals ADD COLUMN valid_before INTEGER;
        ALTER TABLE withdrawals ADD COLUMN signed_at INTEGER;
      `);
    },
  },
  {
    version: 12,
    name: "ledger: drop the status CHECK (adds 'unconfirmed')",
    backupFirst: (db) => ledgerHasCheck(db),
    up: (db) => {
      if (!ledgerHasCheck(db)) return;
      db.exec(`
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
      `);
    },
  },
  {
    version: 13,
    name: "runs: state, owner and saved run",
    up: (db) => {
      if (hasColumn(db, "runs", "run_json")) return;
      db.exec(`
        ALTER TABLE runs ADD COLUMN state TEXT;
        ALTER TABLE runs ADD COLUMN owner TEXT;
        ALTER TABLE runs ADD COLUMN finished_at TEXT;
        ALTER TABLE runs ADD COLUMN run_json TEXT;
      `);
    },
  },
  {
    version: 14,
    name: "lookup indexes (after the ledger rebuild, so they land on the final table)",
    up: (db) =>
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_ledger_service ON ledger (service_id, id);
        CREATE INDEX IF NOT EXISTS idx_ledger_buyer_ts ON ledger (lower(buyer), ts);
        CREATE INDEX IF NOT EXISTS idx_sales_seller_payer ON sales (seller, lower(payer));
        CREATE INDEX IF NOT EXISTS idx_runs_owner_ts ON runs (owner, ts);
      `),
  },
  {
    version: 15,
    name: "leases: one holder at a time for the background loops",
    up: (db) => db.exec("CREATE TABLE IF NOT EXISTS leases (name TEXT PRIMARY KEY, holder TEXT NOT NULL, expires_at INTEGER NOT NULL)"),
  },
];

export function currentVersion(db: Db): number {
  const t = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='schema_version'").get();
  if (!t) return 0;
  return ((db.prepare("SELECT MAX(version) AS v FROM schema_version").get() as { v: number | null }).v ?? 0) as number;
}

/**
 * Runs every step after the database's current version. `file` (when the database is a file) is where a pre-step copy goes.
 * A newer database than this code knows is refused: running old code on a newer schema could corrupt it.
 */
export function migrate(db: Db, file: string | null, steps: Migration[] = MIGRATIONS): number[] {
  db.exec("CREATE TABLE IF NOT EXISTS schema_version (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL DEFAULT (datetime('now')))");
  const known = steps.at(-1)?.version ?? 0;
  const have = currentVersion(db);
  if (have > known) throw new Error(`database is at schema version ${have}, newer than this code (${known}); refusing to start. Deploy the newer code.`);

  const applied: number[] = [];
  for (const step of steps.filter((s) => s.version > have)) {
    if (file && step.backupFirst?.(db)) {
      const backup = `${file}.pre-v${step.version}.bak`;
      if (!existsSync(backup)) {
        db.pragma("wal_checkpoint(TRUNCATE)");
        copyFileSync(file, backup);
      }
    }
    try {
      db.transaction(() => {
        step.up(db);
        db.prepare("INSERT INTO schema_version (version, name) VALUES (?, ?)").run(step.version, step.name);
      })();
    } catch (err: any) {
      throw new Error(`migration ${step.version} (${step.name}) failed and was rolled back: ${err?.message ?? err}`);
    }
    applied.push(step.version);
  }
  return applied;
}
