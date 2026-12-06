import type { AgentStatus } from "@autark/core";
import { db } from "../db.js";
import { log } from "../log.js";
import { publishStatus } from "../desk/hcs.js";
import { workerTick } from "../workers.js";
import { firmFor } from "./firm.js";
import { refreshProposals } from "./proposals.js";

/**
 * A firm's solvency status, from its own books like the Export Desk's: no money left after spending is "insolvent", under an
 * hour of runway at the recent rate is "paused", else "active". It is a label buyers and the CFO read, published on the
 * ledger topic under the firm's ENS name. It never pauses a listing by itself: that stays the owner's button.
 */

db.exec(`
CREATE TABLE IF NOT EXISTS firm_status (
  user_address TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  runway_hours REAL,
  published_at TEXT NOT NULL
);
`);

export interface FirmStatus {
  status: AgentStatus;
  runwayHours: number | null;
  balance: bigint | null;
}

export function statusFromBooks(wallet: { balance: string | null; runwayDays: number | null }, spent: bigint): FirmStatus {
  const balance = wallet.balance === null ? null : BigInt(wallet.balance);
  const runwayHours = wallet.runwayDays === null ? null : wallet.runwayDays * 24;
  if (balance !== null && balance <= 0n && spent > 0n) return { status: "insolvent", runwayHours: 0, balance };
  if (runwayHours !== null && runwayHours < 1) return { status: "paused", runwayHours, balance };
  return { status: "active", runwayHours, balance };
}

export async function firmStatus(user: string, deps?: Parameters<typeof firmFor>[1]): Promise<FirmStatus> {
  const f = await firmFor(user, deps);
  return statusFromBooks(f.wallet, BigInt(f.totals.spent));
}

/** Publishes the firm's status when it changed since the last time. Returns what was published, or null. */
export async function publishFirmStatus(user: string, name: string, deps?: Parameters<typeof firmFor>[1]): Promise<FirmStatus | null> {
  const s = await firmStatus(user, deps);
  const last = db.prepare("SELECT status FROM firm_status WHERE user_address = ?").get(user.toLowerCase()) as { status: string } | undefined;
  if (last?.status === s.status) return null;
  await publishStatus({ agent: name, status: s.status, runwayHours: s.runwayHours ?? 0, balanceUnits: (s.balance ?? 0n).toString() });
  db.prepare(
    `INSERT INTO firm_status (user_address, status, runway_hours, published_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(user_address) DO UPDATE SET status = excluded.status, runway_hours = excluded.runway_hours, published_at = excluded.published_at`,
  ).run(user.toLowerCase(), s.status, s.runwayHours, new Date().toISOString());
  return s;
}

let timer: NodeJS.Timeout | null = null;

/** Every few minutes, publishes the status of each firm that has claimed a name. */
export function startFirmStatusLoop(intervalMs = 10 * 60_000) {
  if (timer) return;
  const tick = async () => {
    const rows = db.prepare("SELECT user_address, name FROM firm_ens LIMIT 500").all() as { user_address: string; name: string }[];
    let ok = true;
    for (const r of rows) {
      try {
        // The firm's own fleet rules: file what needs the owner's decision (pause a failing agent, fix a chain's price).
        refreshProposals(r.user_address);
        const s = await publishFirmStatus(r.user_address, r.name);
        if (s) {
          log("info", "firm: status published", { name: r.name, status: s.status });
          // The agents' records on the firm's own name carry that status; bring them up to date (own cooldown applies).
          const { refreshRecords } = await import("./ensName.js");
          await refreshRecords(r.user_address).catch((err) => log("info", "firm: records not refreshed", { name: r.name, why: String(err?.message ?? err).slice(0, 120) }));
        }
      } catch (err: any) {
        ok = false;
        log("warn", "firm: status failed", { name: r.name, error: String(err?.message ?? err).slice(0, 160) });
      }
    }
    workerTick("firm-status", ok);
  };
  timer = setInterval(() => void tick(), intervalMs);
  timer.unref();
}
