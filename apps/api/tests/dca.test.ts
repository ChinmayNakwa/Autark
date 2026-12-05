import { beforeEach, describe, expect, it } from "vitest";
import { createSession } from "../src/auth/session.js";
import { tinybars } from "../src/cfo/model.js";
import { db } from "../src/db.js";
import { choose, DEFAULTS, lookFrom, sauceHealth, savingsFor, savingsFrom } from "../src/dca/dca.js";
import { addDecision, dcaSpentSince, getSettings, listFor } from "../src/dca/store.js";
import { SESSION_COOKIE } from "../src/http/cors.js";
import { capForUser, setLimits } from "../src/x402/userCap.js";

const { registry } = await import("../src/registry/routes.js");

const ME = "0x1111111111111111111111111111111111111111";
const OTHER = "0x2222222222222222222222222222222222222222";
const WALLET = "0.0.5001";

const history = (...prices: number[]) => prices.map((price, i) => ({ ts: i, price }));
const steady = history(0.02, 0.02, 0.02);
const cheap = () => lookFrom({ v2: 0.019, v1: 0.018 }, steady, 0n);
const SAVED = tinybars(5);
const never = () => Promise.reject(new Error("should not be asked"));

const buy = (status: "executed" | "refused" | "held", amount = "500") =>
  addDecision({ user_address: ME, account: WALLET, token: "SAUCE", kind: "buy", source: "llm", amount, reason: "r", status });

beforeEach(() => {
  db.exec("DELETE FROM dca_decisions; DELETE FROM dca_settings; DELETE FROM ledger; DELETE FROM users; DELETE FROM sessions");
  db.prepare("INSERT INTO users (address, agent_account_id) VALUES (?, ?)").run(ME, WALLET);
});

describe("SAUCE price safety", () => {
  it("needs two pools that agree and no sudden move", () => {
    expect(sauceHealth({ v2: 0.02, v1: 0.018 }, 0.02).state).toBe("ok");
    expect(sauceHealth({ v2: 0.02, v1: 0.01 }, null).state).toBe("unsafe");
    expect(sauceHealth({ v2: 0.025, v1: 0.024 }, 0.02).state).toBe("unsafe");
    expect(sauceHealth({ v2: null, v1: 0.02 }, null).state).toBe("degraded");
  });
});

describe("a user's DCA choice", () => {
  const wallet = tinybars(50);

  it("takes the model's buy or wait", async () => {
    const c = await choose(wallet, cheap(), DEFAULTS, SAVED, async () => '{"action":"buy","amount_hbar":0.7,"reason":"5% cheaper than usual"}');
    expect(c).toMatchObject({ kind: "buy", amount: tinybars(0.7), source: "llm" });
    const h = await choose(wallet, cheap(), DEFAULTS, SAVED, async () => '{"action":"hold","reason":"waiting for a better price"}');
    expect(h).toMatchObject({ kind: "hold", amount: 0n, source: "llm" });
  });

  it("falls back to the rules when the model fails, without repeating its key", async () => {
    const c = await choose(wallet, cheap(), DEFAULTS, SAVED, async () => Promise.reject(new Error("bad key sk-secret123456")), "sk-secret123456");
    expect(c).toMatchObject({ kind: "buy", amount: DEFAULTS.maxBuy, source: "rules" });
    expect(c.note).not.toContain("sk-secret123456");
  });

  it("waits without asking a model when prices are unsafe or history is short", async () => {
    expect(await choose(wallet, lookFrom({ v2: 0.02, v1: 0.01 }, steady, 0n), DEFAULTS, SAVED, never)).toMatchObject({ kind: "hold", source: "rules" });
    expect(await choose(wallet, lookFrom({ v2: 0.02, v1: 0.019 }, history(0.02), 0n), DEFAULTS, SAVED, never)).toMatchObject({ kind: "hold", source: "rules" });
  });
});

describe("saving from earnings", () => {
  it("may spend only the user's share of earnings, less what was already saved", () => {
    expect(savingsFrom(1000n, 50n, 20)).toEqual({ earned: 1000n, setAside: 200n, saved: 50n, available: 150n });
    expect(savingsFrom(1000n, 500n, 20).available).toBe(0n);
    expect(savingsFor(ME, 20)).toMatchObject({ earned: 0n, available: 0n });
  });

  it("waits, without asking a model, until enough is set aside", async () => {
    const c = await choose(tinybars(50), cheap(), DEFAULTS, tinybars(0.05), never);
    expect(c).toMatchObject({ kind: "hold", source: "rules" });
    expect(c.reason).toContain("set aside");
  });

  it("never lets the rules spend more than is set aside", async () => {
    const c = await choose(tinybars(50), cheap(), DEFAULTS, tinybars(0.3), async () => "not json");
    expect(c).toMatchObject({ kind: "buy", amount: tinybars(0.3), source: "rules" });
  });
});

describe("DCA money counting", () => {
  it("counts only buys that spent, per wallet", () => {
    buy("executed");
    buy("refused", "900");
    buy("held", "900");
    expect(dcaSpentSince(new Date(Date.now() - 60_000).toISOString(), WALLET)).toBe(500n);
    expect(dcaSpentSince(new Date(Date.now() - 60_000).toISOString(), "0.0.9999")).toBe(0n);
  });

  it("counts toward the user's own daily spending limit", async () => {
    setLimits(ME, { dailyLimit: 1000n, lowBalance: null });
    buy("executed", "800");
    const cap = capForUser(ME, WALLET);
    expect(await cap.reserve(300n)).toBeNull();
    expect(await cap.reserve(200n)).not.toBeNull();
  });
});

describe("DCA routes", () => {
  const as = (user: string) => ({ cookie: `${SESSION_COOKIE}=${createSession(user).token}`, "content-type": "application/json" });
  const put = (body: unknown, headers = as(ME)) => registry.request("/mine/dca/settings", { method: "PUT", headers, body: JSON.stringify(body) });

  it("are for signed-in wallets only", async () => {
    expect((await registry.request("/mine/dca")).status).toBe(401);
    expect((await registry.request("/mine/dca/decide", { method: "POST" })).status).toBe(401);
    expect((await registry.request("/mine/dca/sell", { method: "POST" })).status).toBe(401);
  });

  it("refuse a token that is not offered", async () => {
    expect((await registry.request("/mine/dca?token=USDC", { headers: as(ME) })).status).toBe(400);
    expect((await registry.request("/mine/dca/decide?token=__proto__", { method: "POST", headers: as(ME) })).status).toBe(400);
  });

  it("save each user's own limits inside the ceilings", async () => {
    expect((await put({ maxBuyHbar: 2, sharePct: 35 })).status).toBe(200);
    expect(getSettings(ME)).toEqual({ maxBuy: tinybars(2), sharePct: 35 });
    expect(getSettings(OTHER)).toBeNull();
    expect((await put({ maxBuyHbar: 50, sharePct: 20 })).status).toBe(400);
    expect((await put({ maxBuyHbar: 2, sharePct: 150 })).status).toBe(400);
    expect(listFor(OTHER)).toEqual([]);
  });
});
