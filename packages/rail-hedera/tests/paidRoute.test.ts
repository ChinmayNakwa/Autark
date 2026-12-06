import { Hono } from "hono";
import { encodePaymentSignatureHeader } from "@x402/core/http";
import { describe, expect, it } from "vitest";
import { memoryReplayGuard } from "../src/replay.js";
import { paidRoute } from "../src/paidRoute.js";

/** A facilitator stand-in that records the order of verify, settle and the job. */
function fakeServer(log: string[], settleOk = true) {
  const req = { scheme: "exact", network: "hedera:testnet", asset: "0.0.0", payTo: "0.0.9", amount: "100", maxTimeoutSeconds: 120, extra: {} };
  return async () =>
    ({
      buildPaymentRequirements: async () => [req],
      findMatchingRequirements: () => req,
      createPaymentRequiredResponse: async (_r: unknown, _res: unknown, error: string) => ({ x402Version: 2, error, accepts: [req] }),
      verifyPayment: async () => (log.push("verify"), { isValid: true, payer: "0.0.42" }),
      settlePayment: async () => (log.push("settle"), settleOk ? { success: true, transaction: "0.0.42@1.1", network: "hedera:testnet", payer: "0.0.42" } : { success: false, errorReason: "insufficient balance" }),
    }) as any;
}

const payment = (n: number) => encodePaymentSignatureHeader({ x402Version: 2, payload: { n }, accepted: {} } as any);

function app(opts: { settle?: "after" | "before"; fail?: boolean; settleOk?: boolean; refund?: boolean }) {
  const log: string[] = [];
  const sales: any[] = [];
  const a = new Hono();
  a.post(
    "/job",
    paidRoute({
      seller: "desk",
      description: "d",
      price: 100n,
      payTo: "0.0.9",
      inputSchema: {},
      outputSchema: {},
      replay: memoryReplayGuard(),
      resourceServer: fakeServer(log, opts.settleOk ?? true),
      settle: opts.settle,
      refund: opts.refund ? async (r) => (log.push(`refund ${r.amount} to ${r.payer}`), "0.0.9@2.2") : undefined,
      onSale: (s) => sales.push(s),
      handler: async () => {
        log.push("job");
        if (opts.fail) throw new Error("supplier down");
        return { ok: true };
      },
    }),
  );
  return { a, log, sales };
}

const call = (a: Hono, n = 1) => a.request("/job", { method: "POST", body: "{}", headers: { "PAYMENT-SIGNATURE": payment(n) } });

describe("paidRoute settle order", () => {
  it("by default runs the job, then settles", async () => {
    const { a, log } = app({});
    expect((await call(a)).status).toBe(200);
    expect(log).toEqual(["verify", "job", "settle"]);
  });

  it("with settle: before, settles first and never starts a job it was not paid for", async () => {
    const ok = app({ settle: "before" });
    expect((await call(ok.a)).status).toBe(200);
    expect(ok.log).toEqual(["verify", "settle", "job"]);

    const unpaid = app({ settle: "before", settleOk: false });
    const res = await call(unpaid.a, 2);
    expect(res.status).toBe(402);
    expect(unpaid.log).not.toContain("job");
  });

  it("refunds a job that fails after settling, and says so to the buyer", async () => {
    const { a, log, sales } = app({ settle: "before", fail: true, refund: true });
    const res = await call(a, 3);
    expect(res.headers.get("PAYMENT-RESPONSE")).toBeTruthy();
    const body = (await res.json()) as any;
    expect(body).toMatchObject({ charged: true, refunded: true, refundTx: "0.0.9@2.2" });
    expect(body.error).toMatch(/service failed, charged: supplier down; refunded/);
    expect(log).toEqual(["verify", "settle", "job", "refund 100 to 0.0.42"]);
    expect(sales.at(-1)).toMatchObject({ status: "refunded", amount: "0" });
  });

  it("keeps the old 'not charged' wording when the job runs first", async () => {
    const { a } = app({ fail: true });
    const body = (await (await call(a, 4)).json()) as any;
    expect(body).toMatchObject({ charged: false });
    expect(body.error).toBe("service failed, not charged: supplier down");
  });
});
