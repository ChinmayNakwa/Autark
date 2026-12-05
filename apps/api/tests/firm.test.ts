import { beforeEach, describe, expect, it } from "vitest";
import { createSession } from "../src/auth/session.js";
import { db } from "../src/db.js";
import { adviceFor, firmFor, runwayDays, type FirmListing } from "../src/firm/firm.js";
import { SESSION_COOKIE } from "../src/http/cors.js";
import { addLedger, addSale, upsertService, walletOwner } from "../src/registry/store.js";
import { service } from "./helpers.js";

const { registry } = await import("../src/registry/routes.js");

const ME = "0x1111111111111111111111111111111111111111";
const OTHER_USER = "0x2222222222222222222222222222222222222222";
const MY_AGENT = "0.0.5001";

const buy = (over: { buyer: string; serviceId: string; paid: string; status?: "paid" | "unconfirmed" | "refused" }) =>
  addLedger({
    buyer: over.buyer,
    seller: "0.0.1001",
    serviceId: over.serviceId,
    serviceName: over.serviceId,
    endpoint: "http://seller.test",
    listed: over.paid,
    asked: over.paid,
    paid: over.status === "paid" || !over.status ? over.paid : "0",
    status: over.status ?? "paid",
    latencyMs: 1,
  });

const listing = (over: Partial<FirmListing> = {}): FirmListing => ({
  id: "a",
  name: "a",
  kind: "agent",
  price: 100n,
  verification: "verified",
  verificationNote: "",
  paused: false,
  earningsSource: "sales",
  sales: 1,
  earned: 100n,
  cost: 0n,
  ...over,
});

beforeEach(() => {
  db.exec("DELETE FROM services; DELETE FROM ledger; DELETE FROM sales; DELETE FROM users; DELETE FROM sessions");
  db.prepare("INSERT INTO users (address, agent_account_id) VALUES (?, ?)").run(ME, MY_AGENT);
  upsertService(service({ id: "mine", name: "mine", owner: walletOwner(ME) }));
  upsertService(service({ id: "theirs", name: "theirs", owner: walletOwner(OTHER_USER) }));
});

describe("my firm", () => {
  it("shows only my listings, and counts neither my own purchases nor refused ones as income", async () => {
    buy({ buyer: "0.0.9", serviceId: "mine", paid: "300" });
    buy({ buyer: MY_AGENT, serviceId: "mine", paid: "500" });
    buy({ buyer: "0.0.9", serviceId: "mine", paid: "700", status: "refused" });
    buy({ buyer: "0.0.9", serviceId: "theirs", paid: "900" });
    const firm = await firmFor(ME, { balance: async () => 7000n });
    expect(firm.listings.map((l) => l.id)).toEqual(["mine"]);
    // An external endpoint: only what was bought through Autark is known.
    expect(firm.listings[0]).toMatchObject({ earningsSource: "autark", sales: 1, earned: "300" });
    expect(firm.totals).toEqual({ earned: "300", spent: "500", sales: 1 });
    expect(firm.wallet).toEqual({ accountId: MY_AGENT, balance: "7000", runwayDays: 98 });
  });

  it("counts an unconfirmed payment as spend, ignores another wallet's spend and anything older than the window", async () => {
    buy({ buyer: MY_AGENT, serviceId: "theirs", paid: "40", status: "unconfirmed" });
    buy({ buyer: "0.0.9", serviceId: "theirs", paid: "1000" });
    expect((await firmFor(ME, { balance: async () => 0n })).totals.spent).toBe("40");
    expect((await firmFor(ME, { balance: async () => 0n, now: Date.now() + 8 * 86_400_000 })).totals.spent).toBe("0");
  });

  it("does not take the server's sales rows for a seller it does not run", async () => {
    addSale({ seller: "mine", payer: "0.0.9", amount: "999", status: "paid", latencyMs: 1 });
    expect((await firmFor(ME, { balance: async () => 0n })).totals.earned).toBe("0");
  });

  it("still answers when the balance cannot be read", async () => {
    const firm = await firmFor(ME, {
      balance: async () => {
        throw new Error("mirror node down");
      },
    });
    expect(firm.wallet).toEqual({ accountId: MY_AGENT, balance: null, runwayDays: null });
  });

  it("is for signed-in wallets only, and answers for the wallet in the session", async () => {
    expect((await registry.request("/mine/firm")).status).toBe(401);
    db.exec("UPDATE users SET agent_account_id = NULL");
    const res = await registry.request("/mine/firm", { headers: { cookie: `${SESSION_COOKIE}=${createSession(OTHER_USER).token}` } });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { listings: { id: string }[] }).listings.map((l) => l.id)).toEqual(["theirs"]);
  });
});

describe("advice", () => {
  const base = { hasAccount: true, balance: 10_000n, spent: 0n, listings: [] as FirmListing[] };

  it("says nothing when all is well", () => {
    expect(adviceFor({ ...base, listings: [listing()] })).toEqual([]);
  });

  it("warns about a short runway", () => {
    expect(runwayDays(100n, 700n)).toBe(1);
    expect(adviceFor({ ...base, balance: 100n, spent: 700n })[0].text).toMatch(/about 1 days/);
  });

  it("warns about a chain that pays more than it earns, and a failed check", () => {
    const out = adviceFor({ ...base, listings: [listing({ kind: "chain", cost: 200n }), listing({ id: "b", verification: "mismatch" })] });
    expect(out.map((a) => [a.level, a.listingId])).toEqual([
      ["warn", "a"],
      ["warn", "b"],
    ]);
  });

  it("does not claim 'no sales' for a seller whose sales it cannot see", () => {
    expect(adviceFor({ ...base, listings: [listing({ earningsSource: "autark", sales: 0, earned: 0n })] })).toEqual([]);
  });
});
