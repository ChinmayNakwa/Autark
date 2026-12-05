import { beforeEach, describe, expect, it } from "vitest";
import { createSession } from "../src/auth/session.js";
import { canonical } from "../src/buyer/catalogue.js";
import { addChainRun, getChain, upsertChain } from "../src/chains/store.js";
import { db } from "../src/db.js";
import { decideProposal, listActivity, pendingProposals, QUIET_MS, refreshProposals, setPaused } from "../src/firm/proposals.js";
import { SESSION_COOKIE } from "../src/http/cors.js";
import { addLedger, deleteService, getService, searchServices, setVerification, upsertService, walletOwner } from "../src/registry/store.js";
import { service } from "./helpers.js";

const { registry } = await import("../src/registry/routes.js");

const ME = "0x1111111111111111111111111111111111111111";
const OTHER_USER = "0x2222222222222222222222222222222222222222";

const supplier = (id: string, price: string) => {
  const s = upsertService(service({ id, name: id, price }));
  setVerification(id, { verification: "verified", note: "" });
  return s;
};

/** A chain of mine that sells at `price` and hires two suppliers. */
function chain(price = "3000", subBudget = "2000") {
  const a = supplier("aa", "1000");
  supplier("bb", "1000");
  upsertService(service({ id: "mine", name: "mine", price, owner: walletOwner(ME) }));
  const key = canonical([a.category, a.inputSchema, a.outputSchema]);
  upsertChain({ serviceId: "mine", owner: ME, subBudget: BigInt(subBudget), steps: ["aa", "bb"].map((serviceId) => ({ serviceId, input: {}, key })) });
}

const lostMoney = () => addChainRun({ serviceId: "mine", kind: "test", outcome: "failed", stepsPaid: 1, stepsCached: 0, cost: 500n, earned: 0n, latencyMs: 1 });

const failedCall = (serviceId: string, reason: string | null = null) =>
  addLedger({ buyer: "0.0.9", seller: "0.0.1001", serviceId, serviceName: serviceId, endpoint: "http://seller.test", listed: "1", paid: "0", status: "failed_not_charged", reason, latencyMs: 1 });

const kinds = () => pendingProposals(ME).map((p) => p.kind);

beforeEach(() => {
  db.exec("DELETE FROM services; DELETE FROM chain_sellers; DELETE FROM chain_runs; DELETE FROM ledger; DELETE FROM users; DELETE FROM sessions; DELETE FROM proposals; DELETE FROM activity");
});

describe("pausing a failing listing", () => {
  beforeEach(() => void upsertService(service({ id: "mine", name: "mine", owner: walletOwner(ME) })));

  it("is suggested for a failed check, and approving hides it from buyers until resumed", () => {
    setVerification("mine", { verification: "mismatch", note: "wrong price" });
    refreshProposals(ME);
    refreshProposals(ME);
    expect(kinds()).toEqual(["pause"]);
    expect(getService("mine")!.paused).toBeUndefined();
    decideProposal(ME, pendingProposals(ME)[0].id, true);
    expect(getService("mine")!.paused).toBe(true);
    expect(searchServices().map((s) => s.id)).toEqual([]);
    setPaused(ME, "mine", false);
    expect(searchServices().map((s) => s.id)).toEqual(["mine"]);
    expect(listActivity(ME).map((a) => a.action)).toEqual(["resumed", "approved", "paused", "proposed"]);
  });

  it("is suggested after five failures in a row, but not for a buyer's own limits", () => {
    for (let i = 0; i < 4; i++) failedCall("mine");
    failedCall("mine", "budget: too low");
    refreshProposals(ME);
    expect(kinds()).toEqual([]);
    failedCall("mine");
    refreshProposals(ME);
    expect(kinds()).toEqual(["pause"]);
  });

  it("is not repeated for a week after a rejection", () => {
    setVerification("mine", { verification: "mismatch", note: "" });
    refreshProposals(ME);
    decideProposal(ME, pendingProposals(ME)[0].id, false);
    refreshProposals(ME);
    expect(kinds()).toEqual([]);
    refreshProposals(ME, Date.now() + QUIET_MS + 1000);
    expect(kinds()).toEqual(["pause"]);
  });

  it("is withdrawn, not applied, once the listing passes again", () => {
    setVerification("mine", { verification: "mismatch", note: "" });
    refreshProposals(ME);
    const { id } = pendingProposals(ME)[0];
    setVerification("mine", { verification: "verified", note: "" });
    expect(() => decideProposal(ME, id, true)).toThrow(/nothing was applied/);
    expect(getService("mine")!.paused).toBeUndefined();
    expect(kinds()).toEqual([]);
  });

  it("belongs to its owner only, and goes away with the listing", () => {
    setVerification("mine", { verification: "mismatch", note: "" });
    refreshProposals(ME);
    const { id } = pendingProposals(ME)[0];
    expect(() => decideProposal(OTHER_USER, id, true)).toThrow(/no such proposal/);
    expect(() => setPaused(OTHER_USER, "mine", true)).toThrow(/no listing/);
    deleteService("mine");
    expect(kinds()).toEqual([]);
  });
});

describe("a chain", () => {
  it("is left alone while it makes money", () => {
    chain();
    refreshProposals(ME);
    expect(kinds()).toEqual([]);
  });

  it("that lost money on a thin margin gets a price covering its steps", () => {
    chain("2100");
    lostMoney();
    refreshProposals(ME);
    expect(pendingProposals(ME)[0].summary).toMatch(/raise its price/i);
    decideProposal(ME, pendingProposals(ME)[0].id, true);
    expect(getService("mine")!.price).toBe("2400");
    expect(getChain("mine")!.subBudget).toBe(2000n);
  });

  it("whose supplier got dearer may spend more, and the price still covers it", () => {
    chain("3000");
    db.prepare("UPDATE services SET price = '2500' WHERE id = 'bb'").run();
    refreshProposals(ME);
    decideProposal(ME, pendingProposals(ME)[0].id, true);
    expect(getService("mine")!.price).toBe("4200");
    expect(getChain("mine")!.subBudget).toBe(3500n);
  });

  it("with a broken step is offered another seller of the same job that fits the sub-budget", () => {
    chain();
    supplier("dear", "5000");
    supplier("cc", "900");
    setVerification("bb", { verification: "mismatch", note: "" });
    refreshProposals(ME);
    expect(kinds()).toEqual(["replace_step"]);
    decideProposal(ME, pendingProposals(ME)[0].id, true);
    const hired = getChain("mine")!.steps.map((s) => s.serviceId);
    expect(hired[0]).toBe("aa");
    expect(["aa", "cc"]).toContain(hired[1]);
  });
});

describe("routes", () => {
  const as = (user: string) => ({ headers: { cookie: `${SESSION_COOKIE}=${createSession(user).token}` } });

  it("need a signed-in owner", async () => {
    upsertService(service({ id: "mine", name: "mine", owner: walletOwner(ME) }));
    const pause = "/mine/firm/listings/mine/pause";
    expect((await registry.request(pause, { method: "POST" })).status).toBe(401);
    expect((await registry.request(pause, { method: "POST", ...as(OTHER_USER) })).status).toBe(404);
    expect((await registry.request(pause, { method: "POST", ...as(ME) })).status).toBe(200);
    const firm = (await (await registry.request("/mine/firm", as(ME))).json()) as { listings: { paused: boolean }[]; activity: { action: string }[] };
    expect(firm.listings[0].paused).toBe(true);
    expect(firm.activity[0].action).toBe("paused");
    expect((await registry.request("/mine/firm/proposals/999/approve", { method: "POST", ...as(ME) })).status).toBe(404);
  });
});
