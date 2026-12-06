import type { Context } from "hono";
import { timingSafeEqual } from "node:crypto";
import { config } from "../config.js";
import { currentVersion } from "../dbMigrations.js";
import { db } from "../db.js";
import { HOLDER, WORKERS_LEASE, leaseHolder } from "../leader.js";
import { log } from "../log.js";
import { workerHealth } from "../workers.js";

/**
 * /healthz answers "restart me?" and stays one database query. /readyz answers "is everything I depend on working?": the
 * database, the schema version, the Hedera mirror node, the payment facilitator, the background loops and backups. It never
 * returns 503 for a slow outside service (restarting would not fix that), only when the database itself is gone.
 */
export type ProbeResult = { ok: boolean; ms: number; status?: number; error?: string };

const PROBE_TTL_MS = 15_000;
const PROBE_TIMEOUT_MS = 3_000;
const probeCache = new Map<string, { at: number; result: ProbeResult }>();

export async function probe(name: string, url: string, fetchFn: typeof fetch = fetch, now = Date.now()): Promise<ProbeResult> {
  const hit = probeCache.get(name);
  if (hit && now - hit.at < PROBE_TTL_MS) return hit.result;
  const started = Date.now();
  let result: ProbeResult;
  try {
    const res = await fetchFn(url, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    // Any answer below 500 means the service is up (a facilitator may 404 a path it does not serve).
    result = { ok: res.status < 500, ms: Date.now() - started, status: res.status };
  } catch (err: any) {
    result = { ok: false, ms: Date.now() - started, error: err?.name === "TimeoutError" ? "timed out" : "unreachable" };
  }
  probeCache.set(name, { at: now, result });
  return result;
}
export const clearProbeCache = () => probeCache.clear();

export const backupsConfigured = (env: Record<string, string | undefined> = process.env) =>
  Boolean(env.B2_BUCKET && env.B2_ENDPOINT && env.B2_KEY_ID && env.B2_APP_KEY);

export async function readiness(fetchFn: typeof fetch = fetch) {
  let dbOk = true;
  let schemaVersion: number | null = null;
  try {
    db.prepare("SELECT 1").get();
    schemaVersion = currentVersion(db);
  } catch (err: any) {
    dbOk = false;
    log("error", "readyz: database check failed", { error: String(err?.message ?? err) });
  }
  const [mirror, facilitator] = await Promise.all([
    probe("mirror", `${config.hedera.mirrorUrl}/blocks?limit=1`, fetchFn),
    probe("facilitator", `${config.facilitatorUrl.replace(/\/$/, "")}/supported`, fetchFn),
  ]);
  const workers = workerHealth();
  const stalled = Object.entries(workers).filter(([, w]) => w.stalled).map(([n]) => n);
  const failing = Object.entries(workers).filter(([, w]) => !w.ok).map(([n]) => n);
  const holder = dbOk ? leaseHolder(WORKERS_LEASE) : null;
  const problems = [
    ...(mirror.ok ? [] : ["mirror node not answering"]),
    ...(facilitator.ok ? [] : ["payment facilitator not answering"]),
    ...stalled.map((n) => `worker ${n} has stalled`),
    ...failing.map((n) => `worker ${n} failed its last pass`),
  ];
  const status = !dbOk ? "down" : problems.length ? "degraded" : "ok";
  return {
    httpStatus: dbOk ? 200 : 503,
    body: {
      status,
      problems,
      database: { ok: dbOk, schemaVersion },
      dependencies: { mirror, facilitator },
      workers,
      leader: { workersLease: holder === null ? "free" : holder === HOLDER ? "this process" : "another process", runWorkers: config.runWorkers },
      backups: { configured: backupsConfigured() },
    },
  };
}

export async function readyz(c: Context) {
  const r = await readiness();
  return c.json(r.body, r.httpStatus as 200 | 503);
}

// ---- metrics ---------------------------------------------------------------------------------------------------------

const esc = (v: string) => v.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");

/** Prometheus text format: process, workers, lease, ledger and database. Everything is a cheap read. */
export function metricsText(now = Date.now()): string {
  const out: string[] = [];
  const gauge = (name: string, help: string, rows: [Record<string, string>, number][]) => {
    out.push(`# HELP ${name} ${help}`, `# TYPE ${name} gauge`);
    for (const [labels, value] of rows) {
      const l = Object.entries(labels).map(([k, v]) => `${k}="${esc(v)}"`).join(",");
      out.push(`${name}${l ? `{${l}}` : ""} ${value}`);
    }
  };
  gauge("autark_uptime_seconds", "Seconds since this process started.", [[{}, Math.round(process.uptime())]]);
  const workers = Object.entries(workerHealth(now));
  gauge("autark_worker_last_tick_age_seconds", "Seconds since a background worker last finished a pass.", workers.map(([n, w]) => [{ worker: n }, w.ageSec]));
  gauge("autark_worker_ok", "1 when the worker's last pass succeeded.", workers.map(([n, w]) => [{ worker: n }, w.ok ? 1 : 0]));
  gauge("autark_worker_stalled", "1 when the worker has been silent for three times its interval.", workers.map(([n, w]) => [{ worker: n }, w.stalled ? 1 : 0]));
  gauge("autark_workers_lease_held", "1 when this process holds the lease for the money and chain loops.", [[{}, leaseHolder(WORKERS_LEASE, now) === HOLDER ? 1 : 0]]);
  gauge("autark_schema_version", "Database schema version.", [[{}, currentVersion(db)]]);
  const ledger = db.prepare("SELECT status, COUNT(*) AS n FROM ledger GROUP BY status").all() as { status: string; n: number }[];
  gauge("autark_ledger_rows", "Ledger rows by status.", ledger.map((r) => [{ status: r.status }, r.n]));
  const open = db.prepare("SELECT COUNT(*) AS n, MIN(ts) AS oldest FROM ledger WHERE status = 'unconfirmed'").get() as { n: number; oldest: string | null };
  gauge("autark_ledger_unconfirmed_oldest_age_seconds", "Age of the oldest payment whose outcome is still unknown (0 when none).", [[{}, open.oldest ? Math.max(0, Math.round((now - Date.parse(open.oldest)) / 1000)) : 0]]);
  const size = db.prepare("SELECT page_count * page_size AS bytes FROM pragma_page_count(), pragma_page_size()").get() as { bytes: number };
  gauge("autark_database_bytes", "Size of the SQLite database.", [[{}, size.bytes]]);
  gauge("autark_backups_configured", "1 when Backblaze backup settings are present.", [[{}, backupsConfigured() ? 1 : 0]]);
  return `${out.join("\n")}\n`;
}

/** /metrics needs the admin token (x-admin-token); with ADMIN_TOKEN unset it is off, so a public API never exposes it. */
export function metrics(c: Context) {
  const want = Buffer.from(config.adminToken);
  const got = Buffer.from(c.req.header("x-admin-token") ?? "");
  if (!want.length) return c.json({ error: "metrics are off: set ADMIN_TOKEN" }, 404);
  if (got.length !== want.length || !timingSafeEqual(got, want)) return c.json({ error: "wrong or missing x-admin-token" }, 401);
  return c.body(metricsText(), 200, { "content-type": "text/plain; version=0.0.4; charset=utf-8" });
}
