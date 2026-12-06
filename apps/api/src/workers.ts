import { config } from "./config.js";

const ticks = new Map<string, { lastTick: string; ok: boolean }>();

/** A background worker calls this after each pass. A pass that failed still counts; `ok` says how it went, the log says why. */
export const workerTick = (name: string, ok = true) => void ticks.set(name, { lastTick: new Date().toISOString(), ok });

/** Last pass of each worker that has run. A stale lastTick means that worker has stalled. */
export const workerStatus = () => Object.fromEntries(ticks);

/** How often each worker should tick, in ms. A worker silent for three times that is stalled. Unlisted workers are never judged. */
const expectedEveryMs = (): Record<string, number> => ({
  resolver: 15_000,
  credibility: 60_000,
  ens: 60_000,
  "ens-watcher": config.ens.watchIntervalSec * 1000,
  governance: config.fleet.intervalSec * 1000,
  "mcp-checks": 5 * 60_000,
});

export interface WorkerHealth {
  lastTick: string;
  ok: boolean;
  ageSec: number;
  stalled: boolean;
}

/**
 * Each worker that has ticked at least once, with how long ago and whether it has gone quiet. A worker that never ran in this
 * process (a standby, or RUN_WORKERS=off) is simply absent: the process holding the lease is the one to ask.
 */
export function workerHealth(now = Date.now(), expected = expectedEveryMs()): Record<string, WorkerHealth> {
  return Object.fromEntries(
    [...ticks].map(([name, t]) => {
      const age = now - Date.parse(t.lastTick);
      const every = expected[name];
      return [name, { ...t, ageSec: Math.round(age / 1000), stalled: Boolean(every) && age > every * 3 }];
    }),
  );
}
