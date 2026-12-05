import { beforeEach, describe, expect, it } from "vitest";
import { createSession } from "../src/auth/session.js";
import { config } from "../src/config.js";
import { db } from "../src/db.js";
import { firmFor } from "../src/firm/firm.js";
import { SESSION_COOKIE } from "../src/http/cors.js";
import { addLedger } from "../src/registry/store.js";
import { capForUser, getLimits, setLimits } from "../src/x402/userCap.js";

const { registry } = await import("../src/registry/routes.js");

const ME = "0x1111111111111111111111111111111111111111";
const WALLET = "0.0.5001";

const spend = (amount: string) =>
  addLedger({ buyer: WALLET, seller: "0.0.1001", serviceId: "fx", serviceName: "fx", endpoint: "http://seller.test", listed: amount, asked: amount, paid: amount, status: "paid", latencyMs: 1 });

beforeEach(() => {
  db.exec("DELETE FROM ledger; DELETE FROM users; DELETE FROM sessions");
  db.prepare("INSERT INTO users (address, agent_account_id) VALUES (?, ?)").run(ME, WALLET);
});

describe("a user's daily limit", () => {
  it("refuses what would pass it, counting what was spent and what is in flight", async () => {
    setLimits(ME, { dailyLimit: 1000n, lowBalance: null });
    const cap = capForUser(ME, WALLET);
    spend("400");
    const held = await cap.reserve(500n);
    expect(held).not.toBeNull();
    expect(await cap.reserve(200n)).toBeNull();
    held!.release();
    expect(await cap.reserve(200n)).not.toBeNull();
  });

  it("lets two payments racing for the last of it through only once", async () => {
    setLimits(ME, { dailyLimit: 1000n, lowBalance: null });
    const cap = capForUser(ME, WALLET);
    const both = await Promise.all([cap.reserve(600n), cap.reserve(600n)]);
    expect(both.filter(Boolean)).toHaveLength(1);
  });

  it("takes effect on a payer that already exists, and zero stops all spending", async () => {
    const cap = capForUser(ME, WALLET);
    expect(await cap.reserve(1n)).not.toBeNull();
    setLimits(ME, { dailyLimit: 0n, lowBalance: null });
    expect(await cap.reserve(1n)).toBeNull();
    expect(cap.status()).toMatchObject({ enabled: true, limit: "0", remaining: "0", windowMinutes: 1440 });
  });

  it("cannot loosen the platform's cap", async () => {
    setLimits(ME, { dailyLimit: config.spendCap.limit * 100n, lowBalance: null });
    const cap = capForUser(ME, WALLET);
    expect(await cap.reserve(config.spendCap.limit + 1n)).toBeNull();
    expect(cap.status().limit).toBe(config.spendCap.limit.toString());
  });
});

describe("saving limits", () => {
  const put = (body: unknown, signedIn = true) =>
    registry.request("/mine/firm/limits", {
      method: "PUT",
      headers: { "content-type": "application/json", ...(signedIn ? { cookie: `${SESSION_COOKIE}=${createSession(ME).token}` } : {}) },
      body: JSON.stringify(body),
    });

  it("stores them for the signed-in wallet and can clear them", async () => {
    expect((await put({ dailyLimit: "5000", lowBalance: "100" })).status).toBe(200);
    expect(getLimits(ME)).toEqual({ dailyLimit: 5000n, lowBalance: 100n });
    expect((await put({ dailyLimit: null, lowBalance: null })).status).toBe(200);
    expect(getLimits(ME)).toEqual({ dailyLimit: null, lowBalance: null });
  });

  it("refuses a visitor, a missing field and anything that is not a whole amount", async () => {
    expect((await put({ dailyLimit: "1", lowBalance: null }, false)).status).toBe(401);
    for (const body of [{ dailyLimit: "1" }, { dailyLimit: "-1", lowBalance: null }, { dailyLimit: "1.5", lowBalance: null }, { dailyLimit: 5, lowBalance: null }, null])
      expect((await put(body)).status).toBe(400);
    expect(getLimits(ME)).toEqual({ dailyLimit: null, lowBalance: null });
  });

  it("warns when the balance is under the user's mark", async () => {
    setLimits(ME, { dailyLimit: null, lowBalance: 500n });
    expect((await firmFor(ME, { balance: async () => 499n })).advice.map((a) => a.text).join()).toMatch(/below your warning/);
    expect((await firmFor(ME, { balance: async () => 500n })).advice).toEqual([]);
  });
});
