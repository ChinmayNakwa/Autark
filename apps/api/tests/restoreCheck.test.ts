import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { migrate } from "../src/dbMigrations.js";
import { checkDatabase } from "../scripts/restore-check.js";

const dir = mkdtempSync(join(tmpdir(), "autark-rc-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("restore check", () => {
  it("reports a healthy migrated database with its row counts", () => {
    const file = join(dir, "good.db");
    const db = new Database(file);
    migrate(db, file);
    db.prepare("INSERT INTO users (address) VALUES ('0xa')").run();
    db.close();
    const r = checkDatabase(file);
    expect(r.ok).toBe(true);
    expect(r.integrity).toBe("ok");
    expect(r.rows.users).toBe(1);
    expect(r.schemaVersion).toBeGreaterThan(0);
  });

  it("fails a database that was never migrated", () => {
    const file = join(dir, "bare.db");
    new Database(file).close();
    expect(checkDatabase(file).ok).toBe(false);
  });
});
