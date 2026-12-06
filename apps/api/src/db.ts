import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { migrate } from "./dbMigrations.js";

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


// The schema lives in dbMigrations.ts, applied in order; a failing step stops the boot with the database untouched by it.
migrate(db, DB_FILE === ":memory:" ? null : DB_FILE);
