import { createHash } from "node:crypto";
import type { PaymentPayload } from "@x402/core/types";
import { inspectHederaTransaction } from "@x402/hedera";

/**
 * The Hedera transaction id inside the signed transaction bytes, or undefined if the payload carries none we can decode.
 * Never read an id from any other payload field: those are whatever the payer chose to send.
 */
export function signedTransactionId(payload: PaymentPayload): string | undefined {
  const tx = (payload.payload as { transaction?: unknown } | undefined)?.transaction;
  if (typeof tx !== "string" || !tx) return undefined;
  try {
    return inspectHederaTransaction(tx).transactionId;
  } catch {
    return undefined;
  }
}

/**
 * Replay key for a Hedera x402 payload: the transaction id from the signed bytes (unique on Hedera, and what the
 * mirror node can look up). Falls back to a hash of the bytes, then of the whole payload, when they cannot be decoded.
 */
export function replayKey(payload: PaymentPayload): string {
  const id = signedTransactionId(payload);
  if (id) return id;
  const p = payload.payload as { transaction?: string } | undefined;
  if (typeof p?.transaction === "string") {
    return "tx:" + createHash("sha256").update(p.transaction).digest("hex");
  }
  return "sig:" + createHash("sha256").update(JSON.stringify(payload.payload)).digest("hex");
}

export interface ReplayGuard {
  claim(key: string, seller: string): boolean;
  release(key: string): void;
  settled(key: string, tx: string): void;
}

/** In-memory replay guard (API is single-process). Swap for SQLite in apps/api later. */
export function memoryReplayGuard(): ReplayGuard {
  const pending = new Map<string, { seller: string; status: "pending" | "settled"; tx?: string }>();
  return {
    claim(key, seller) {
      if (pending.has(key)) return false;
      pending.set(key, { seller, status: "pending" });
      return true;
    },
    release(key) {
      const row = pending.get(key);
      if (row?.status === "pending") pending.delete(key);
    },
    settled(key, tx) {
      const row = pending.get(key);
      if (row) pending.set(key, { ...row, status: "settled", tx });
    },
  };
}
