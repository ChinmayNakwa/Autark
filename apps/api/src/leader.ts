import { randomUUID } from "node:crypto";
import { db } from "./db.js";
import { log } from "./log.js";

/**
 * One holder at a time for the loops that move money or write to a chain. A holder owns the lease while it keeps renewing
 * it; if it dies, the lease runs out and another process takes over. The lease lives in the database, so it works across
 * processes on the same disk (it does not make two machines safe: SQLite is still one file on one disk).
 */
export const LEASE_TTL_MS = 30_000;
export const HOLDER: string = randomUUID();

/** The lease every leader-only loop shares: they all run in one process, so they take it together. */
export const WORKERS_LEASE = "workers";

/** Takes the lease if it is free, expired or already ours; renews it when ours. True when we hold it afterwards. */
export function acquireLease(name: string, holder = HOLDER, now = Date.now(), ttlMs = LEASE_TTL_MS): boolean {
  const r = db
    .prepare(
      `INSERT INTO leases (name, holder, expires_at) VALUES (?, ?, ?)
       ON CONFLICT(name) DO UPDATE SET holder = excluded.holder, expires_at = excluded.expires_at
       WHERE leases.holder = excluded.holder OR leases.expires_at <= ?`,
    )
    .run(name, holder, now + ttlMs, now);
  return r.changes > 0;
}

/** Gives the lease up at once (a clean shutdown), so a successor does not wait for it to run out. */
export function releaseLease(name: string, holder = HOLDER) {
  db.prepare("DELETE FROM leases WHERE name = ? AND holder = ?").run(name, holder);
}

export const leaseHolder = (name: string, now = Date.now()): string | null =>
  ((db.prepare("SELECT holder FROM leases WHERE name = ? AND expires_at > ?").get(name, now) as { holder: string } | undefined)?.holder ?? null);

export interface LeaderOptions {
  /** Called once, when this process becomes the leader. */
  onLead: () => void;
  /** Called if the lease is lost after leading. The loops cannot be stopped one by one, so the default exits the process. */
  onLost?: () => void;
  ttlMs?: number;
}

/**
 * Starts the loops here only while this process holds the lease `name`. Tries now, then keeps trying (a standby) every
 * third of the lease; once leading it renews at the same rate. Returns a stop function that also releases the lease.
 */
export function runAsLeader(name: string, opts: LeaderOptions): () => void {
  const ttl = opts.ttlMs ?? LEASE_TTL_MS;
  let leading = false;
  const tick = () => {
    let held = false;
    try {
      held = acquireLease(name, HOLDER, Date.now(), ttl);
    } catch (err: any) {
      log("error", "leader: lease check failed", { name, error: String(err?.message ?? err) });
    }
    if (held && !leading) {
      leading = true;
      log("info", "leader: lease taken, starting background loops", { name, holder: HOLDER });
      opts.onLead();
    } else if (!held && leading) {
      leading = false;
      log("error", "leader: lease lost; stopping so two processes never run the loops", { name });
      (opts.onLost ?? (() => process.exit(1)))();
    }
  };
  tick();
  const timer = setInterval(tick, Math.max(1000, Math.floor(ttl / 3)));
  timer.unref();
  return () => {
    clearInterval(timer);
    if (leading) releaseLease(name);
  };
}
