import Database from "better-sqlite3";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { MIGRATIONS, currentVersion, migrate, type Migration } from "../src/dbMigrations.js";

const dir = mkdtempSync(join(tmpdir(), "autark-ver-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const last = MIGRATIONS.at(-1)!.version;

describe("schema versioning", () => {
  it("numbers the steps 1..n with no gaps", () => {
    expect(MIGRATIONS.map((m) => m.version)).toEqual(MIGRATIONS.map((_, i) => i + 1));
  });

  it("stamps a fresh database at the latest version, and a second run changes nothing", () => {
    const db = new Database(":memory:");
    expect(migrate(db, null)).toHaveLength(last);
    expect(currentVersion(db)).toBe(last);
    expect(migrate(db, null)).toEqual([]);
  });

  it("stamps a database that predates the version table, keeping its rows and making a safety copy before the ledger rebuild", () => {
    const path = join(dir, "legacy.db");
    const old = new Database(path);
    old.exec(`
      CREATE TABLE ledger (
        id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, run_id TEXT, buyer TEXT NOT NULL, seller TEXT NOT NULL, service_id TEXT,
        service_name TEXT NOT NULL, endpoint TEXT NOT NULL, listed TEXT NOT NULL, asked TEXT, paid TEXT NOT NULL DEFAULT '0', tx_hash TEXT,
        status TEXT NOT NULL CHECK (status IN ('paid','refused')), reason TEXT, latency_ms INTEGER NOT NULL DEFAULT 0
      );
      INSERT INTO ledger (ts,buyer,seller,service_name,endpoint,listed,status) VALUES ('t','b','s','n','e','1','paid');
    `);
    migrate(old, path);
    expect(currentVersion(old)).toBe(last);
    expect(old.prepare("SELECT COUNT(*) AS n FROM ledger").get()).toEqual({ n: 1 });
    expect(existsSync(`${path}.pre-v12.bak`)).toBe(true);
    const copy = new Database(`${path}.pre-v12.bak`, { readonly: true });
    expect(copy.prepare("SELECT COUNT(*) AS n FROM ledger").get()).toEqual({ n: 1 });
    copy.close();
    old.close();
  });

  it("makes no safety copy for a fresh database", () => {
    const path = join(dir, "fresh.db");
    const db = new Database(path);
    migrate(db, path);
    expect(existsSync(`${path}.pre-v12.bak`)).toBe(false);
    db.close();
  });

  it("rolls a failing step back whole, stops, and resumes from it next time", () => {
    const db = new Database(":memory:");
    let broken = true;
    const steps: Migration[] = [
      { version: 1, name: "a", up: (d) => d.exec("CREATE TABLE a (x)") },
      {
        version: 2,
        name: "b",
        up: (d) => {
          d.exec("CREATE TABLE b (x)");
          if (broken) throw new Error("boom");
        },
      },
    ];
    expect(() => migrate(db, null, steps)).toThrow(/migration 2 \(b\) failed and was rolled back: boom/);
    expect(currentVersion(db)).toBe(1);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'b'").all()).toHaveLength(0);
    broken = false;
    expect(migrate(db, null, steps)).toEqual([2]);
  });

  it("refuses a database newer than the code", () => {
    const db = new Database(":memory:");
    migrate(db, null);
    db.prepare("INSERT INTO schema_version (version, name) VALUES (?, 'future')").run(last + 1);
    expect(() => migrate(db, null)).toThrow(/newer than this code/);
  });
});
