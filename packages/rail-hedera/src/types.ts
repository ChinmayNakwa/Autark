/** Seller listing shape used by SafePayer / price checks (SQLite or ENS later). */
export interface PaidService {
  id: string;
  name: string;
  endpoint: string;
  method: "GET" | "POST";
  /** Listed price in asset base units (stringified bigint). */
  price: string;
  payTo: string;
  network: string;
  asset: string;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
}

export type LedgerStatus =
  | "paid"
  | "paid_output_rejected"
  | "refused"
  | "failed_not_charged"
  | "unconfirmed"
  | "settle_failed"
  | "replay_rejected";

export interface LedgerAuth {
  /** Hedera account id of the payer (or EVM alias). */
  from: string;
  /** Replay key (tx id or payload hash). */
  nonce: string;
  /** Unix seconds — signature / tx validity end. */
  validBefore: number;
  signedAt: number;
}

export interface LedgerWrite {
  runId?: string;
  buyer: string;
  seller: string;
  serviceId: string;
  serviceName: string;
  endpoint: string;
  listed: string;
  asked?: string | null;
  paid: string;
  txHash?: string | null;
  status: LedgerStatus;
  reason?: string | null;
  latencyMs: number;
  auth?: LedgerAuth | null;
}

export interface SaleWrite {
  seller: string;
  payer?: string;
  amount: string;
  txHash?: string;
  status: string;
  reason?: string;
  latencyMs: number;
}

export type OnLedger = (row: LedgerWrite) => { id: number } | void;
export type OnSale = (row: SaleWrite) => void;
