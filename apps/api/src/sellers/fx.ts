import { ServiceError } from "../x402/paidRoute.js";

const cache = new Map<string, { at: number; rate: number; date: string; source: string }>();

export type FxSource = "frankfurter" | "er-api";

async function frankfurter(from: string, to: string) {
  const res = await fetch(`https://api.frankfurter.app/latest?from=${from}&to=${to}`, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) return null;
  const j: any = await res.json();
  const rate = j?.rates?.[to];
  return typeof rate === "number" ? { rate, date: String(j.date), source: "frankfurter (ECB)" } : null;
}

async function erApi(from: string, to: string) {
  const res = await fetch(`https://open.er-api.com/v6/latest/${from}`, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) return null;
  const j: any = await res.json();
  const rate = j?.rates?.[to];
  if (typeof rate !== "number") return null;
  const date = (j.time_last_update_utc ? new Date(j.time_last_update_utc) : new Date()).toISOString().slice(0, 10);
  return { rate, date, source: "open.er-api.com" };
}

/**
 * A rate from `prefer` (ECB reference rates via Frankfurter by default, or open.er-api.com), falling back to the
 * other source. fx-rates prefers Frankfurter; its standby, fx-backup, prefers open.er-api.com.
 */
export async function getRate(from: string, to: string, prefer: FxSource = "frankfurter"): Promise<{ rate: number; date: string; source: string }> {
  from = from.toUpperCase();
  to = to.toUpperCase();
  if (from === to) return { rate: 1, date: new Date().toISOString().slice(0, 10), source: "identity" };
  const key = `${prefer}:${from}:${to}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 10 * 60_000) return { rate: hit.rate, date: hit.date, source: `${hit.source} (cached)` };

  const order = prefer === "frankfurter" ? [frankfurter, erApi] : [erApi, frankfurter];
  for (const source of order) {
    const r = await source(from, to).catch(() => null);
    if (r) {
      cache.set(key, { at: Date.now(), ...r });
      return r;
    }
  }
  throw new ServiceError(`no rate available for ${from}->${to}`, 422);
}
