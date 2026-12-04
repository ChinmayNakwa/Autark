import { encodePaymentRequiredHeader } from "@x402/core/http";
import type { PaymentRequired } from "@x402/core/types";
import { ASSET, NETWORK } from "../src/config.js";
import type { Service } from "../src/registry/store.js";

/** Hedera seller account ids used in fakes (not real keys). */
export const SELLER = "0.0.1001";
export const OTHER = "0.0.1002";

export const service = (over: Partial<Service> = {}): Service => ({
  id: "test-fx",
  name: "test-fx",
  category: "data",
  endpoint: "http://seller.test/fx",
  method: "GET",
  price: "1000",
  network: NETWORK,
  asset: ASSET,
  payTo: SELLER,
  inputSchema: { type: "object" },
  outputSchema: { type: "object", required: ["rate"], properties: { rate: { type: "number" } } },
  description: "",
  owner: "external",
  verification: "unchecked",
  verificationNote: "",
  verifiedAt: null,
  ...over,
});

export const accept = (over: Record<string, unknown> = {}) => ({
  scheme: "exact",
  network: NETWORK,
  amount: "1000",
  asset: ASSET,
  payTo: SELLER,
  maxTimeoutSeconds: 120,
  extra: { assetTransferMethod: "cryptoTransfer" },
  ...over,
});

export const paymentRequired = (a: Record<string, unknown> = accept()): PaymentRequired =>
  ({
    x402Version: 2,
    error: "PAYMENT-SIGNATURE header is required",
    resource: { url: "http://seller.test/fx", description: "fx", mimeType: "application/json" },
    accepts: [a],
  }) as any;

/** A 402 response the way a standard x402 v2 seller sends it. */
export const challenge402 = (a: Record<string, unknown> = accept()) =>
  new Response(JSON.stringify(paymentRequired(a)), {
    status: 402,
    headers: { "PAYMENT-REQUIRED": encodePaymentRequiredHeader(paymentRequired(a)), "Content-Type": "application/json" },
  });
