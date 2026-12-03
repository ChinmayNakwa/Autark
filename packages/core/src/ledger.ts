/** Shared ledger / status event shapes (PLAN.md §8). SQLite today; HCS sink tomorrow. */

export type LedgerKind = "revenue" | "cogs" | "inference" | "transfer";

export interface LedgerEvent {
  v: 1;
  ts: string;
  agent: string;
  kind: LedgerKind;
  amountUnits: string;
  asset: string;
  counterparty: string;
  txId: string;
  jobId: string;
}

export type AgentStatus = "active" | "paused" | "insolvent";

export interface StatusEvent {
  v: 1;
  ts: string;
  agent: string;
  kind: "status";
  status: AgentStatus;
  runwayHours: number;
  balanceUnits: string;
}

export type AutarkEvent = LedgerEvent | StatusEvent;

export interface LedgerSink {
  record(event: AutarkEvent): Promise<void> | void;
}

export class MemoryLedgerSink implements LedgerSink {
  readonly events: AutarkEvent[] = [];
  record(event: AutarkEvent) {
    this.events.push(event);
  }
}

export function ledgerEvent(
  partial: Omit<LedgerEvent, "v" | "ts"> & { ts?: string },
): LedgerEvent {
  return {
    v: 1,
    ts: partial.ts ?? new Date().toISOString(),
    agent: partial.agent,
    kind: partial.kind,
    amountUnits: partial.amountUnits,
    asset: partial.asset,
    counterparty: partial.counterparty,
    txId: partial.txId,
    jobId: partial.jobId,
  };
}

export function statusEvent(
  partial: Omit<StatusEvent, "v" | "ts" | "kind"> & { ts?: string },
): StatusEvent {
  return {
    v: 1,
    ts: partial.ts ?? new Date().toISOString(),
    agent: partial.agent,
    kind: "status",
    status: partial.status,
    runwayHours: partial.runwayHours,
    balanceUnits: partial.balanceUnits,
  };
}
