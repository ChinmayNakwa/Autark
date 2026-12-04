import { describe, expect, it } from "vitest";
import type { PaymentRequired, PaymentRequirements } from "@x402/core/types";
import { checkAgainstListing } from "../src/checkListing.js";
import type { PaidService } from "../src/types.js";

const service: PaidService = {
  id: "fx",
  name: "fx-pulse",
  endpoint: "http://127.0.0.1:4099/fx",
  method: "GET",
  price: "100000",
  payTo: "0.0.11710369",
  network: "hedera:testnet",
  asset: "0.0.0",
  inputSchema: {},
  outputSchema: {},
};

function pr(over: Partial<PaymentRequirements> = {}): PaymentRequired {
  const accept: PaymentRequirements = {
    scheme: "exact",
    network: "hedera:testnet",
    asset: "0.0.0",
    payTo: "0.0.11710369",
    amount: "100000",
    maxTimeoutSeconds: 120,
    extra: { feePayer: "0.0.7162784" },
    ...over,
  };
  return { x402Version: 2, error: "Payment required", accepts: [accept] };
}

describe("checkAgainstListing (Hedera)", () => {
  it("accepts a matching exact HBAR quote", () => {
    expect(checkAgainstListing(service, pr()).ok).toBe(true);
  });

  it("refuses overcharge", () => {
    const r = checkAgainstListing(service, pr({ amount: "1000000" }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/10x|asked/);
  });

  it("refuses wrong payTo", () => {
    const r = checkAgainstListing(service, pr({ payTo: "0.0.1" }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/payTo/);
  });

  it("refuses wrong asset", () => {
    const r = checkAgainstListing(service, pr({ asset: "0.0.429274" }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/asset/);
  });

  it("refuses wrong network", () => {
    const r = checkAgainstListing(service, pr({ network: "hedera:mainnet" }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/network/);
  });

  it("allows asking less than listed", () => {
    expect(checkAgainstListing(service, pr({ amount: "50000" })).ok).toBe(true);
  });
});
