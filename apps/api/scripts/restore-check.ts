// Checks a database file, typically one just restored from the backup bucket: `npm run restore:check -w @autark/api -- <file>`.
// Opens it read-only, runs SQLite's integrity check and prints the schema version and the row count of the tables that matter.
import Database from "better-sqlite3";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const TABLES = ["users", "services", "ledger", "sales", "runs", "sessions"];

export interface DbReport {
  ok: boolean;
  integrity: string;
  schemaVersion: number | null;
  rows: Record<string, number | null>;
}

export function checkDatabase(file: string): DbReport {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    const integrity = (db.prepare("PRAGMA integrity_check").get() as { integrity_check: string }).integrity_check;
    const has = (t: string) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?").get(t));
    const schemaVersion = has("schema_version") ? ((db.prepare("SELECT MAX(version) AS v FROM schema_version").get() as { v: number | null }).v ?? null) : null;
    const rows = Object.fromEntries(TABLES.map((t) => [t, has(t) ? (db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n : null]));
    return { ok: integrity === "ok" && schemaVersion !== null, integrity, schemaVersion, rows };
  } finally {
    db.close();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const file = process.argv[2];
  if (!file || !existsSync(file)) {
    console.error("usage: npm run restore:check -w @autark/api -- <database file>");
    process.exit(2);
  }
  const report = checkDatabase(file);
  console.log(JSON.stringify(report, null, 2));
  process.exit(report.ok ? 0 : 1);
}
