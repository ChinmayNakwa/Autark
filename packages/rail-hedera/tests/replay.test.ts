import { describe, expect, it } from "vitest";
import type { PaymentPayload } from "@x402/core/types";
import { AccountId, Hbar, TransactionId, TransferTransaction } from "@x402/hedera";
import { memoryReplayGuard, replayKey, signedTransactionId } from "../src/replay.js";

const accepted = {
  scheme: "exact",
  network: "hedera:testnet",
  asset: "0.0.0",
  payTo: "0.0.5005",
  amount: "1000",
  maxTimeoutSeconds: 60,
};

function signedBytes(id: string) {
  const tx = new TransferTransaction()
    .setTransactionId(TransactionId.fromString(id))
    .setNodeAccountIds([AccountId.fromString("0.0.3")])
    .addHbarTransfer("0.0.1234", Hbar.fromTinybars(-1000))
    .addHbarTransfer("0.0.5005", Hbar.fromTinybars(1000))
    .freeze();
  return Buffer.from(tx.toBytes()).toString("base64");
}

describe("replayKey + memoryReplayGuard", () => {
  it("hashes transaction bytes when no transactionId", () => {
    const payload = {
      x402Version: 2,
      accepted: {
        scheme: "exact",
        network: "hedera:testnet",
        asset: "0.0.0",
        payTo: "0.0.1",
        amount: "1",
        maxTimeoutSeconds: 60,
      },
      payload: { transaction: "abc123" },
    } as PaymentPayload;
    expect(replayKey(payload)).toMatch(/^tx:[a-f0-9]{64}$/);
  });

  it("uses the transaction id inside the signed bytes", () => {
    const payload = { x402Version: 2, accepted, payload: { transaction: signedBytes("0.0.1234@1700000000.000000001") } } as PaymentPayload;
    expect(signedTransactionId(payload)).toBe("0.0.1234@1700000000.000000001");
    expect(replayKey(payload)).toBe("0.0.1234@1700000000.000000001");
  });

  it("ignores a transactionId field the payer added next to the bytes", () => {
    const payload = {
      x402Version: 2,
      accepted,
      payload: { transaction: signedBytes("0.0.1234@1700000000.000000001"), transactionId: "0.0.9@1600000000.000000000" },
    } as unknown as PaymentPayload;
    expect(replayKey(payload)).toBe("0.0.1234@1700000000.000000001");
  });

  it("does not trust a bare transactionId with no bytes", () => {
    const payload = { x402Version: 2, accepted, payload: { transactionId: "0.0.9@1600000000.000000000" } } as unknown as PaymentPayload;
    expect(replayKey(payload)).toMatch(/^sig:[a-f0-9]{64}$/);
  });

  it("claims once then rejects replay", () => {
    const g = memoryReplayGuard();
    expect(g.claim("k1", "fx")).toBe(true);
    expect(g.claim("k1", "fx")).toBe(false);
    g.release("k1");
    expect(g.claim("k1", "fx")).toBe(true);
    g.settled("k1", "0.0.1@1.2");
    expect(g.claim("k1", "fx")).toBe(false);
  });
});
