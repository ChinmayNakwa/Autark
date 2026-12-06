import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { privateKeyToAccount } from "viem/accounts";
import { createAgentAccount } from "../src/agents/wallet.js";
import { config } from "../src/config.js";
import { db } from "../src/db.js";
import { defaultCtx, saveCfoFirm, signingCtx, userCtx, withCtx } from "../src/cfo/ctx.js";
import { cfoSigner, cfoWallet } from "../src/cfo/evm.js";
import { addCfoLooseSauce, addDcaSauce, cfoSauceOf, insertDecision, movableSauce } from "../src/cfo/store.js";
import { DESK_BASE_PRICE, evaluateSolvency, getDeskState, refreshAfterJob, setDeskState } from "../src/desk/solvency.js";
import "../src/fleet/childDesk.js"; // registers the listing-follows-price listener
import { QuotaError, returnQuota, takeQuota, usedToday } from "../src/platform/quota.js";
import { getService, upsertService } from "../src/registry/store.js";
import { BRIEF_ID } from "../src/sellers/brief.js";
import { checkApproval, issueApproval, UserWardenError } from "../src/warden/userWarden.js";
import { lookupAuthorization } from "../src/x402/chain.js";
import { cfoSpentSince, dailyRoom, setLimits } from "../src/x402/userCap.js";

const A = "0x" + "aa".repeat(20);
const B = "0x" + "bb".repeat(20);

beforeEach(() => {
  config.secretsKey = "ab".repeat(32);
  db.exec("DELETE FROM users; DELETE FROM cfo_firms; DELETE FROM cfo_decisions; DELETE FROM cfo_state; DELETE FROM platform_spend;");
});

describe("the desk's surge price", () => {
  const listDesk = () =>
    upsertService({
      id: BRIEF_ID,
      name: "Autark Export Desk",
      category: "inference",
      endpoint: "http://127.0.0.1:4021/sellers/travel-brief/brief",
      method: "POST",
      price: DESK_BASE_PRICE.toString(),
      network: "hedera:testnet",
      asset: "0.0.429274",
      payTo: "0.0.7",
      inputSchema: {},
      outputSchema: {},
      description: "desk",
      owner: "autark",
    });
  beforeEach(() => setDeskState({ status: "active", priceBps: 100, note: "test reset" }));
  afterEach(() => setDeskState({ status: "active", priceBps: 100, note: "test reset" }));

  it("moves the listing with it, so buyers who check the 402 against the listing still pay it", () => {
    listDesk();
    // 3 jobs of float: runway 3h, under the 6h reprice line.
    evaluateSolvency({ balance: 3_000n * 3n, expectedCost: 3_000n, typicalCost: 3_000n, apply: true });
    expect(getDeskState().priceBps).toBe(120);
    expect(getService(BRIEF_ID)!.price).toBe(((DESK_BASE_PRICE * 120n) / 100n).toString());
  });

  it("drops back to the base price once runway recovers, in the gate and after a job", () => {
    listDesk();
    setDeskState({ priceBps: 120 });
    refreshAfterJob(3_000n * 100n, 3_000n);
    expect(getDeskState()).toMatchObject({ status: "active", priceBps: 100 });
    expect(getService(BRIEF_ID)!.price).toBe(DESK_BASE_PRICE.toString());

    setDeskState({ priceBps: 120 });
    evaluateSolvency({ balance: 3_000n * 100n, expectedCost: 3_000n, typicalCost: 3_000n, apply: true });
    expect(getDeskState().priceBps).toBe(100);
  });
});

describe("a user's CFO and their DCA savings in one wallet", () => {
  it("may move only the SAUCE its own moves produced, never the user's savings", async () => {
    saveCfoFirm(A, {});
    await createAgentAccount(A, { create: async () => "0.0.501" });
    withCtx(userCtx(A), () => {
      // 1000 SAUCE in the wallet, all bought by the user's DCA: the CFO may move none of it.
      expect(movableSauce(1_000n)).toBe(0n);
      addCfoLooseSauce(300n);
      expect(movableSauce(1_000n)).toBe(300n);
      // What the CFO bought to hold is not movable either, and the user's DCA cannot sell it.
      addDcaSauce(200n);
      expect(movableSauce(1_000n)).toBe(300n);
      addCfoLooseSauce(-500n);
      expect(movableSauce(1_000n)).toBe(0n);
    });
    expect(cfoSauceOf(A)).toBe(200n);
  });

  it("leaves Autark's own CFO owning its whole wallet, as before", () => {
    withCtx(defaultCtx(), () => {
      expect(movableSauce(1_000n)).toBe(1_000n);
    });
  });
});

describe("the user's daily limit", () => {
  it("counts their CFO's outgoing moves, not unstakes or sweeps", async () => {
    saveCfoFirm(A, {});
    await createAgentAccount(A, { create: async () => "0.0.501" });
    const now = new Date().toISOString();
    const add = (kind: string, amount: string, status: string, firm = A) =>
      db
        .prepare("INSERT INTO cfo_decisions (ts, trigger, source, action, reason, verdict, status, inputs, steps, error, updated_at, firm) VALUES (?, 'manual', 'rules', ?, 'x', '{}', ?, '{}', '[]', NULL, ?, ?)")
        .run(now, JSON.stringify({ kind, amount, ...(kind === "top_up" ? { agent: "d" } : {}) }), status, now, firm);
    add("stake", "300000000", "executed");
    add("top_up", "100000000", "running");
    add("unstake", "500000000", "executed");
    add("buy", "900000000", "refused");
    add("stake", "700000000", "executed", B);
    const since = new Date(Date.now() - 3_600_000).toISOString();
    expect(cfoSpentSince(since, A)).toBe(400_000_000n);

    expect(dailyRoom(A, "0.0.501")).toBeNull();
    setLimits(A, { dailyLimit: 500_000_000n, lowBalance: null });
    expect(dailyRoom(A, "0.0.501")).toBe(100_000_000n);
  });
});

describe("the platform's daily setup caps", () => {
  it("refuse once a day's setups are used, and give back one that failed", () => {
    process.env.PLATFORM_DAILY_WARDEN = "2";
    try {
      takeQuota("warden", A);
      takeQuota("warden", B);
      expect(() => takeQuota("warden", "0x" + "cc".repeat(20))).toThrow(QuotaError);
      returnQuota("warden", B);
      expect(usedToday("warden")).toBe(1);
      expect(() => takeQuota("warden", B)).not.toThrow();
    } finally {
      delete process.env.PLATFORM_DAILY_WARDEN;
    }
  });
});

describe("approving a held Warden request", () => {
  const ownerKey = `0x${"12".repeat(32)}` as const;
  const me = privateKeyToAccount(ownerKey);

  it("needs the user's own wallet signature on that request's message", async () => {
    const msg = issueApproval(me.address, "0x" + "ee".repeat(20), 7n);
    await expect(checkApproval(me.address, 7n, {})).rejects.toThrow(UserWardenError);
    const other = privateKeyToAccount(`0x${"34".repeat(32)}`);
    await expect(checkApproval(me.address, 7n, { signature: await other.signMessage({ message: msg }) })).rejects.toThrow(/not your wallet/);
    await expect(checkApproval(me.address, 7n, { signature: await me.signMessage({ message: msg }) })).resolves.toBeUndefined();
    // One signature, one approval.
    await expect(checkApproval(me.address, 7n, { signature: await me.signMessage({ message: msg }) })).rejects.toThrow(/approval message first/);
  });

  it("does not take a signature made for another request, or an expired message", async () => {
    const msg8 = issueApproval(me.address, "0x" + "ee".repeat(20), 8n);
    issueApproval(me.address, "0x" + "ee".repeat(20), 9n);
    await expect(checkApproval(me.address, 9n, { signature: await me.signMessage({ message: msg8 }) })).rejects.toThrow(/not your wallet/);
    const old = issueApproval(me.address, "0x" + "ee".repeat(20), 10n, Date.now() - 10 * 60_000);
    await expect(checkApproval(me.address, 10n, { signature: await me.signMessage({ message: old }) })).rejects.toThrow(/approval message first/);
  });
});

describe("the resolver and an unreadable payment id", () => {
  it("keeps the row open instead of guessing it was not charged", async () => {
    const past = Math.floor(Date.now() / 1000) - 3_600;
    for (const nonce of ["tx:abc", "sig:abc"]) {
      expect(await lookupAuthorization({ from: "0.0.1", nonce, validBefore: past, signedAt: past - 180 })).toEqual({ state: "unknown" });
    }
  });
});

describe("signing as a CFO", () => {
  it("needs a context set on purpose: no silent fallback to Autark's key", async () => {
    expect(() => signingCtx()).toThrow(/no CFO context/);
    expect(() => cfoWallet()).toThrow(/no CFO context/);
    saveCfoFirm(A, {});
    await createAgentAccount(A, { create: async () => "0.0.501" });
    const ctx = userCtx(A);
    expect(withCtx(ctx, () => cfoSigner().account.address)).toBe(privateKeyToAccount(ctx.privateKey).address);
  });
});

describe("Autark's governance page", () => {
  it("lists only Autark's own fleet, never a user's desk or its owner's address", async () => {
    const { createFleetAccount } = await import("../src/fleet/accounts.js");
    const { governanceView } = await import("../src/fleet/routes.js");
    await createFleetAccount({ serviceId: "desk-9", label: "desk-9", kind: "child" }, { create: async () => "0.0.901" });
    await createFleetAccount({ serviceId: "udesk-test", label: "desk.someone", kind: "user", owner: A }, { create: async () => "0.0.902" });
    const children = governanceView().children;
    expect(children.map((c) => c.serviceId)).toContain("desk-9");
    expect(children.map((c) => c.serviceId)).not.toContain("udesk-test");
    expect(JSON.stringify(children)).not.toContain(A);
  });
});
