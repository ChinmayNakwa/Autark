import {
  ledgerEvent,
  statusEvent,
  type AutarkEvent,
  type LedgerEvent,
  type LedgerSink,
  type StatusEvent,
} from "@autark/core";
import { AccountId, Client, TopicMessageSubmitTransaction } from "@hiero-ledger/sdk";
import { ASSET, config, fleetName } from "../config.js";
import { db } from "../db.js";
import { operatorConfigured, parsePrivateKey } from "../hedera/operator.js";
import { log } from "../log.js";

/**
 * Public books for the Export Desk: every revenue/COGS/status event lands in SQLite, and — when
 * HCS_LEDGER_TOPIC is set — is also submitted to that Hedera Consensus Service topic.
 */

db.exec(`
CREATE TABLE IF NOT EXISTS desk_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  agent TEXT NOT NULL,
  kind TEXT NOT NULL,
  payload TEXT NOT NULL,
  hcs_tx_id TEXT,
  sequence_number INTEGER
);
CREATE INDEX IF NOT EXISTS idx_desk_events_ts ON desk_events (ts);
`);

const insertEvent = db.prepare(
  `INSERT INTO desk_events (ts, agent, kind, payload, hcs_tx_id, sequence_number)
   VALUES (@ts, @agent, @kind, @payload, @hcsTxId, @sequenceNumber)`,
);

export interface StoredDeskEvent {
  id: number;
  ts: string;
  agent: string;
  kind: string;
  payload: AutarkEvent;
  hcs_tx_id: string | null;
  sequence_number: number | null;
}

export function listDeskEvents(limit = 100): StoredDeskEvent[] {
  const rows = db
    .prepare("SELECT id, ts, agent, kind, payload, hcs_tx_id, sequence_number FROM desk_events ORDER BY id DESC LIMIT ?")
    .all(limit) as { id: number; ts: string; agent: string; kind: string; payload: string; hcs_tx_id: string | null; sequence_number: number | null }[];
  return rows.map((r) => ({
    id: r.id,
    ts: r.ts,
    agent: r.agent,
    kind: r.kind,
    payload: JSON.parse(r.payload) as AutarkEvent,
    hcs_tx_id: r.hcs_tx_id,
    sequence_number: r.sequence_number,
  }));
}

let hcsClient: Client | null = null;

function topicClient(): Client | null {
  if (!config.hcs.ledgerTopic) return null;
  if (!operatorConfigured()) {
    log("warn", "hcs: HCS_LEDGER_TOPIC set but operator key missing; events stay local");
    return null;
  }
  if (hcsClient) return hcsClient;
  const c = Client.forName(config.hedera.network);
  c.setOperator(AccountId.fromString(config.hedera.operatorId), parsePrivateKey(config.hedera.operatorKey));
  hcsClient = c;
  return c;
}

async function submitToHcs(event: AutarkEvent): Promise<{ txId: string; sequenceNumber: number | null } | null> {
  const client = topicClient();
  if (!client || !config.hcs.ledgerTopic) return null;
  try {
    const res = await new TopicMessageSubmitTransaction()
      .setTopicId(config.hcs.ledgerTopic)
      .setMessage(JSON.stringify(event))
      .execute(client);
    const receipt = await res.getReceipt(client);
    return {
      txId: res.transactionId.toString(),
      sequenceNumber: receipt.topicSequenceNumber != null ? Number(receipt.topicSequenceNumber) : null,
    };
  } catch (err: any) {
    log("warn", "hcs: submit failed; event kept in SQLite", { error: String(err?.message ?? err).slice(0, 200) });
    return null;
  }
}

export class DeskLedgerSink implements LedgerSink {
  async record(event: AutarkEvent): Promise<void> {
    const hcs = await submitToHcs(event);
    const kind = event.kind === "status" ? "status" : event.kind;
    insertEvent.run({
      ts: event.ts,
      agent: event.agent,
      kind,
      payload: JSON.stringify(event),
      hcsTxId: hcs?.txId ?? null,
      sequenceNumber: hcs?.sequenceNumber ?? null,
    });
  }
}

let sink: DeskLedgerSink | null = null;
export const deskSink = (): DeskLedgerSink => (sink ??= new DeskLedgerSink());

/** The desk's ENS name, and the agent field on every event it publishes. */
export const DESK_AGENT = fleetName("desk");
/** Names the desk published under before: its books under those names are still its own. */
export const DESK_FORMER_NAMES: readonly string[] = [fleetName("brief")];
const DESK_NAMES = new Set([DESK_AGENT, ...DESK_FORMER_NAMES]);

/** Is this one of the desk's names, current or former? */
export const isDeskName = (agent: string) => DESK_NAMES.has(agent);

/**
 * The desk's events under any of its names, relabelled as `name` (by default its current one): its books and its
 * statuses stay its own across a rename.
 */
export function asDesk<E extends { agent: string }>(events: E[], name: string = DESK_AGENT): E[] {
  return events.map((e) => (isDeskName(e.agent) && e.agent !== name ? { ...e, agent: name } : e));
}

export async function publishLedger(partial: Omit<LedgerEvent, "v" | "ts" | "asset"> & { asset?: string; ts?: string }) {
  const event = ledgerEvent({ ...partial, asset: partial.asset ?? ASSET });
  await deskSink().record(event);
  return event;
}

export async function publishStatus(partial: Omit<StatusEvent, "v" | "ts" | "kind"> & { ts?: string }) {
  const event = statusEvent(partial);
  await deskSink().record(event);
  return event;
}

export function hcsExplorerUrl(): string | null {
  const topic = config.hcs.ledgerTopic;
  if (!topic) return null;
  const net = config.hedera.network === "mainnet" ? "mainnet" : "testnet";
  return `https://hashscan.io/${net}/topic/${topic}`;
}
