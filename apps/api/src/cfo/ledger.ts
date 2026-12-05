import type { AutarkEvent } from "@autark/core";
import { config } from "../config.js";
import { listDeskEvents } from "../desk/hcs.js";

/**
 * The fleet's books as the CFO sees them: read back from the HCS topic on the mirror node, the same public record
 * anyone can check on HashScan. When no topic is set (or the mirror node is down) it falls back to the local copy
 * the desk keeps in SQLite, and says so.
 */
export interface LedgerRead {
  events: AutarkEvent[];
  /** Messages on the topic from accounts outside `config.hcs.ledgerPublishers`: skipped, since anyone can post. */
  untrusted: number;
  source: "hcs" | "local";
  topic: string | null;
  lastSequence: number | null;
}

export function parseTopicMessage(base64: string): AutarkEvent | null {
  try {
    const e = JSON.parse(Buffer.from(base64, "base64").toString("utf8"));
    if (e?.v !== 1 || typeof e.agent !== "string" || typeof e.ts !== "string") return null;
    if (e.kind === "status" && typeof e.status === "string") return e as AutarkEvent;
    if (["revenue", "cogs", "inference", "transfer"].includes(e.kind) && typeof e.amountUnits === "string") return e as AutarkEvent;
    return null;
  } catch {
    return null;
  }
}

export async function readLedger(opts: { sinceMs: number; fetchFn?: typeof fetch; maxPages?: number; publishers?: string[] }): Promise<LedgerRead> {
  const topic = config.hcs.ledgerTopic || null;
  const fetchFn = opts.fetchFn ?? fetch;
  const publishers = new Set(opts.publishers ?? config.hcs.ledgerPublishers);
  if (topic) {
    try {
      const events: AutarkEvent[] = [];
      let untrusted = 0;
      let lastSequence: number | null = null;
      const since = (opts.sinceMs / 1000).toFixed(9);
      // Newest first: if the page cap is hit, what gets left out is the oldest part of the window, never today.
      let next: string | null = `/topics/${topic}/messages?timestamp=gte:${since}&limit=100&order=desc`;
      for (let page = 0; next && page < (opts.maxPages ?? 10); page++) {
        const res = await fetchFn(`${config.hedera.mirrorUrl}${next.replace(/^\/api\/v1/, "")}`, { signal: AbortSignal.timeout(10_000) });
        if (!res.ok) throw new Error(`mirror node ${res.status}`);
        const body = (await res.json()) as {
          messages?: { message: string; sequence_number: number; payer_account_id?: string }[];
          links?: { next?: string | null };
        };
        for (const m of body.messages ?? []) {
          // The topic has no submit key: a message from anyone else could claim any agent's status or books.
          if (!m.payer_account_id || !publishers.has(m.payer_account_id)) {
            untrusted++;
            continue;
          }
          const e = parseTopicMessage(m.message);
          if (e) events.push(e);
          if (lastSequence === null || m.sequence_number > lastSequence) lastSequence = m.sequence_number;
        }
        next = body.links?.next ?? null;
      }
      return { events: events.reverse(), untrusted, source: "hcs", topic, lastSequence };
    } catch {
      // fall through to the local copy
    }
  }
  // Stored newest first; returned oldest first, like the HCS read.
  const local = listDeskEvents(500)
    .reverse()
    .map((r) => r.payload)
    .filter((e) => Date.parse(e.ts) >= opts.sinceMs);
  return { events: local, untrusted: 0, source: "local", topic, lastSequence: null };
}
