import { describe, expect, it } from "vitest";
import type { PaymentPayload } from "@x402/core/types";
import { memoryReplayGuard, replayKey } from "../src/replay.js";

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
