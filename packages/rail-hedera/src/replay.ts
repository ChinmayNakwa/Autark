import { createHash } from "node:crypto";
import type { PaymentPayload } from "@x402/core/types";

/**
 * Replay key for a Hedera x402 payload.
 * Prefer an explicit transactionId when present; otherwise hash the signed tx bytes.
 */
export function replayKey(payload: PaymentPayload): string {
  const p = payload.payload as { transactionId?: string; transaction?: string } | undefined;
  if (p?.transactionId) return p.transactionId;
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
