import { BudgetLedger } from "@autark/core";
import { encodePaymentRequiredHeader, encodePaymentResponseHeader } from "@x402/core/http";
import { PrivateKey } from "@x402/hedera";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SafePayer } from "../src/safePayer.js";
import type { PaidService } from "../src/types.js";

const BUYER = "0.0.2001";
const SELLER = "0.0.5005";
const MIRROR = "https://mirror.test/api/v1";
const ENDPOINT = "https://seller.test/fx";
const PRICE = 1000n;

const service: PaidService = {
  id: "fx",
  name: "fx",
  endpoint: ENDPOINT,
  method: "GET",
  price: PRICE.toString(),
  payTo: SELLER,
  network: "hedera:testnet",
  asset: "0.0.0",
  inputSchema: { type: "object" },
  outputSchema: { type: "object", required: ["rate"], properties: { rate: { type: "number" } } },
};

const required = {
  x402Version: 2,
  error: "PAYMENT-SIGNATURE header is required",
  resource: { url: ENDPOINT, description: "fx", mimeType: "application/json" },
  accepts: [
    {
      scheme: "exact",
      network: "hedera:testnet",
      asset: "0.0.0",
      payTo: SELLER,
      amount: PRICE.toString(),
      maxTimeoutSeconds: 120,
      extra: { feePayer: "0.0.7000", assetTransferMethod: "cryptoTransfer" },
    },
  ],
};

/** What the seller answers to the signed request, and what the mirror node knows afterwards. */
let paidAnswer: () => Response;
let mirrorAnswer: () => Response;
let mirrorCalls: string[];

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });

beforeEach(() => {
  mirrorCalls = [];
  mirrorAnswer = () => json({ _status: { messages: [{ message: "Not found" }] } }, 404);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string | URL, init?: RequestInit) => {
      const u = String(url);
      if (u.startsWith(MIRROR)) {
        mirrorCalls.push(u);
        return mirrorAnswer();
      }
      const signed = new Headers(init?.headers).get("PAYMENT-SIGNATURE");
      if (!signed) return json(required, 402, { "PAYMENT-REQUIRED": encodePaymentRequiredHeader(required as never) });
      return paidAnswer();
    }),
  );
  // Only timers are faked: the held amount is released by a timer that fires when the signature has expired.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const payer = () =>
  new SafePayer({ accountId: BUYER, privateKey: PrivateKey.generateECDSA().toStringRaw(), mirrorUrl: MIRROR, allowPrivateEndpoints: true });

const AFTER_EXPIRY_MS = 201_000;

describe("SafePayer: the run budget after a signed payment", () => {
  it("a seller that says it did not charge: the amount is held until the signature expires, then given back", async () => {
    paidAnswer = () => json({ error: "service failed, not charged", charged: false }, 502);
    const budget = new BudgetLedger(5000n);
    const r = await payer().call(service, {}, { budget });

    expect(r.status).toBe("failed_not_charged");
    expect(budget.reserved).toBe(PRICE);
    expect(budget.remaining).toBe(5000n - PRICE);

    await vi.advanceTimersByTimeAsync(AFTER_EXPIRY_MS);
    expect(mirrorCalls).toHaveLength(1);
    expect(budget.reserved).toBe(0n);
    expect(budget.spent).toBe(0n);
    expect(budget.remaining).toBe(5000n);
  });

  it("a payment rejected with 402 after signing is given back the same way", async () => {
    paidAnswer = () => json({ error: "payment verification failed" }, 402);
    const budget = new BudgetLedger(5000n);
    await payer().call(service, {}, { budget });
    expect(budget.remaining).toBe(5000n - PRICE);
    await vi.advanceTimersByTimeAsync(AFTER_EXPIRY_MS);
    expect(budget.remaining).toBe(5000n);
  });

  it("a seller that said 'not charged' but settled anyway: the amount stays spent", async () => {
    paidAnswer = () => json({ error: "boom" }, 500);
    mirrorAnswer = () => json({ transactions: [{ result: "SUCCESS", transaction_id: "x", transfers: [{ account: SELLER, amount: 1000 }] }] });
    const budget = new BudgetLedger(5000n);
    await payer().call(service, {}, { budget });
    await vi.advanceTimersByTimeAsync(AFTER_EXPIRY_MS);
    expect(budget.spent).toBe(PRICE);
    expect(budget.reserved).toBe(0n);
  });

  it("an unknown outcome (no answer after signing) is settled by the chain the same way", async () => {
    paidAnswer = () => {
      throw new TypeError("socket hang up");
    };
    const budget = new BudgetLedger(5000n);
    const r = await payer().call(service, {}, { budget });
    expect(r.status).toBe("unconfirmed");
    expect(budget.remaining).toBe(5000n - PRICE);
    await vi.advanceTimersByTimeAsync(AFTER_EXPIRY_MS);
    expect(budget.remaining).toBe(5000n);
  });

  it("a mirror node that cannot be reached keeps the amount spent, so a run never overspends", async () => {
    paidAnswer = () => json({ error: "boom" }, 500);
    mirrorAnswer = () => {
      throw new TypeError("mirror down");
    };
    const budget = new BudgetLedger(5000n);
    await payer().call(service, {}, { budget });
    await vi.advanceTimersByTimeAsync(AFTER_EXPIRY_MS);
    expect(budget.spent).toBe(PRICE);
  });

  it("a normal paid call is spent at once and never looked up", async () => {
    paidAnswer = () =>
      json({ rate: 1.25 }, 200, {
        "PAYMENT-RESPONSE": encodePaymentResponseHeader({ success: true, transaction: "0.0.7000@1.2", network: "hedera:testnet", payer: BUYER } as never),
      });
    const budget = new BudgetLedger(5000n);
    const r = await payer().call(service, {}, { budget });
    expect(r.status).toBe("paid");
    expect(budget.spent).toBe(PRICE);
    expect(budget.reserved).toBe(0n);
    await vi.advanceTimersByTimeAsync(AFTER_EXPIRY_MS);
    expect(mirrorCalls).toHaveLength(0);
    expect(budget.spent).toBe(PRICE);
  });
});

describe("SafePayer: trusted prefixes", () => {
  const local = (endpoint: string) => ({ ...service, endpoint });
  const strict = (trustedPrefixes?: string[]) =>
    new SafePayer({ accountId: BUYER, privateKey: PrivateKey.generateECDSA().toStringRaw(), mirrorUrl: MIRROR, allowPrivateEndpoints: false, trustedPrefixes });

  it("a private endpoint is refused unless it starts with a trusted prefix", async () => {
    const r = await strict().call(local("http://127.0.0.1:4021/sellers/fx"), {}, { budget: new BudgetLedger(5000n) });
    expect(r.status).toBe("refused");
    expect(r.reason).toMatch(/endpoint guard/);
    const ok = await strict(["http://127.0.0.1:4021/sellers/"]).call(local("http://127.0.0.1:4021/sellers/fx"), {}, { budget: new BudgetLedger(5000n) });
    expect(ok.status).not.toBe("refused");
  });

  it("dot segments cannot step outside a trusted prefix", async () => {
    const r = await strict(["http://127.0.0.1:4021/sellers/"]).call(local("http://127.0.0.1:4021/sellers/../registry/x"), {}, { budget: new BudgetLedger(5000n) });
    expect(r.status).toBe("refused");
  });
});
