import { describe, expect, it } from "vitest";
import { creditTo, findSettledTransfer, mirrorTransactionId, type MirrorTransaction } from "../src/mirror.js";

const fakeFetch = (body: unknown, status = 200) =>
  (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

const base = { mirrorUrl: "https://mirror.test/api/v1", transactionId: "0.0.1234@1700000000.000000001", payTo: "0.0.5005", asset: "0.0.0", minAmount: 1000n };

describe("mirrorTransactionId", () => {
  it("turns the SDK form into the mirror form", () => {
    expect(mirrorTransactionId("0.0.1234@1700000000.000000001")).toBe("0.0.1234-1700000000-000000001");
  });
  it("leaves anything else alone", () => {
    expect(mirrorTransactionId("0.0.1234-1700000000-000000001")).toBe("0.0.1234-1700000000-000000001");
    expect(mirrorTransactionId("tx:abc")).toBe("tx:abc");
  });
});

describe("creditTo", () => {
  const tx: MirrorTransaction = {
    result: "SUCCESS",
    transfers: [
      { account: "0.0.1234", amount: -1100 },
      { account: "0.0.3", amount: 60 },
      { account: "0.0.98", amount: 40 },
      { account: "0.0.5005", amount: 1000 },
    ],
    token_transfers: [{ token_id: "0.0.429274", account: "0.0.5005", amount: 7 }],
  };
  it("reads the HBAR credit to the account, not the first positive transfer", () => {
    expect(creditTo(tx, "0.0.5005", "0.0.0")).toBe(1000n);
  });
  it("reads token credits only for the matching token", () => {
    expect(creditTo(tx, "0.0.5005", "0.0.429274")).toBe(7n);
    expect(creditTo(tx, "0.0.5005", "0.0.999")).toBe(0n);
  });
});

describe("findSettledTransfer", () => {
  it("accepts a successful transfer that paid payTo enough", async () => {
    const fetchFn = fakeFetch({
      transactions: [{ result: "SUCCESS", transaction_id: "0.0.1234-1700000000-000000001", transfers: [{ account: "0.0.5005", amount: 1000 }] }],
    });
    expect(await findSettledTransfer({ ...base, fetchFn })).toEqual({ transaction: "0.0.1234-1700000000-000000001", amount: 1000n });
  });

  it("rejects a SUCCESS transaction that did not pay the seller (payer landed something else under the id)", async () => {
    const fetchFn = fakeFetch({
      transactions: [{ result: "SUCCESS", transfers: [{ account: "0.0.1234", amount: -60 }, { account: "0.0.3", amount: 60 }] }],
    });
    expect(await findSettledTransfer({ ...base, fetchFn })).toBeNull();
  });

  it("rejects an underpayment and the wrong asset", async () => {
    const fetchFn = fakeFetch({
      transactions: [
        {
          result: "SUCCESS",
          transfers: [{ account: "0.0.5005", amount: 999 }],
          token_transfers: [{ token_id: "0.0.429274", account: "0.0.5005", amount: 5000 }],
        },
      ],
    });
    expect(await findSettledTransfer({ ...base, fetchFn })).toBeNull();
  });

  it("skips failed duplicates and finds the successful record", async () => {
    const fetchFn = fakeFetch({
      transactions: [
        { result: "DUPLICATE_TRANSACTION", transfers: [] },
        { result: "SUCCESS", transaction_id: "x", transfers: [{ account: "0.0.5005", amount: 1000 }] },
      ],
    });
    expect((await findSettledTransfer({ ...base, fetchFn }))?.transaction).toBe("x");
  });

  it("returns null when the mirror has no record", async () => {
    expect(await findSettledTransfer({ ...base, fetchFn: fakeFetch({}, 404) })).toBeNull();
  });
});

describe("findSettledTransfer with notBeforeS", () => {
  const landed = (ts: string) => fakeFetch({ transactions: [{ result: "SUCCESS", consensus_timestamp: ts, transaction_id: "x", transfers: [{ account: "0.0.5005", amount: 1000 }] }] });
  it("ignores a transfer older than the window: it paid for an earlier request, not this one", async () => {
    expect(await findSettledTransfer({ ...base, notBeforeS: 1_700_000_500, fetchFn: landed("1700000000.000000001") })).toBeNull();
  });
  it("accepts one inside the window", async () => {
    expect(await findSettledTransfer({ ...base, notBeforeS: 1_699_999_900, fetchFn: landed("1700000000.000000001") })).toMatchObject({ amount: 1000n });
  });
});
