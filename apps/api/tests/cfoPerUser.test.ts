import { beforeEach, describe, expect, it } from "vitest";
import { createAgentAccount } from "../src/agents/wallet.js";
import { config, toUnits } from "../src/config.js";
import { db } from "../src/db.js";
import { checkLimits, CfoCtxError, CfoLimitError, currentCtx, defaultCtx, isCfoEnabled, saveCfoFirm, userCtx, withCtx, autoFirms } from "../src/cfo/ctx.js";
import { cfoAccount } from "../src/cfo/evm.js";
import { getState, insertDecision, listDecisions, getDecision, setState, lastMoveMs } from "../src/cfo/store.js";

const A = "0x" + "aa".repeat(20);
const B = "0x" + "bb".repeat(20);

beforeEach(() => {
  config.secretsKey = "ab".repeat(32);
  db.exec("DELETE FROM users; DELETE FROM cfo_firms; DELETE FROM cfo_decisions; DELETE FROM cfo_state;");
});

const decision = () =>
  insertDecision({
    ts: new Date().toISOString(),
    trigger: "manual",
    source: "rules",
    action: { kind: "hold" },
    reason: "x",
    verdict: { allowed: true, needsApproval: false, emergency: false, reasons: [] },
    status: "held",
    inputs: {},
    steps: [],
    error: null,
  });

async function mkUser(addr: string, id: string) {
  await createAgentAccount(addr, { create: async () => id });
}

describe("a user's CFO", () => {
  it("needs to be switched on and the wallet to have an account", async () => {
    expect(() => userCtx(A)).toThrow(CfoCtxError);
    saveCfoFirm(A, {});
    expect(() => userCtx(A)).toThrow(/no Hedera account/);
    await mkUser(A, "0.0.501");
    const ctx = userCtx(A);
    expect(ctx).toMatchObject({ firm: A, accountId: "0.0.501", isDefault: false });
    expect(ctx.limits).toEqual({ maxMoveHbar: 5, approveAboveHbar: 2, gasReserveHbar: 3 });
  });

  it("signs with the user's own key, never Autark's", async () => {
    saveCfoFirm(A, {});
    saveCfoFirm(B, {});
    await mkUser(A, "0.0.501");
    await mkUser(B, "0.0.502");
    const a = withCtx(userCtx(A), () => cfoAccount().address);
    const b = withCtx(userCtx(B), () => cfoAccount().address);
    expect(a).not.toBe(b);
    expect(currentCtx().firm).toBe("");
    expect(defaultCtx().isDefault).toBe(true);
  });

  it("keeps decisions, cooldown and state apart per firm", async () => {
    saveCfoFirm(A, {});
    await mkUser(A, "0.0.501");
    const own = decision();
    const mine = withCtx(userCtx(A), () => {
      const d = decision();
      setState("k", "mine");
      return d;
    });
    setState("k", "autark");
    expect(listDecisions().map((d) => d.id)).toEqual([own.id]);
    expect(getDecision(mine.id)).toBeNull();
    expect(withCtx(userCtx(A), () => getDecision(own.id))).toBeNull();
    expect(withCtx(userCtx(A), () => listDecisions().map((d) => d.id))).toEqual([mine.id]);
    expect(getState("k")).toBe("autark");
    expect(withCtx(userCtx(A), () => getState("k"))).toBe("mine");
    expect(withCtx(userCtx(A), () => lastMoveMs())).toBeNull();
  });

  it("holds limits to the ceiling and lists auto firms", () => {
    expect(() => checkLimits({ maxMoveHbar: 11 })).toThrow(CfoLimitError);
    expect(() => checkLimits({ maxMoveHbar: 1, approveAboveHbar: 2 })).toThrow(/cannot be above/);
    saveCfoFirm(A, { maxMoveHbar: 4, approveAboveHbar: 1 }, true);
    expect(isCfoEnabled(A)).toBe(true);
    expect(autoFirms()).toEqual([A]);
  });
});

import { agentLabel, agentTexts, fleetView } from "../src/firm/fleet.js";

describe("a user's fleet", () => {
  it("labels agents safely and writes one record per agent", () => {
    expect(agentLabel("My Agent_v2!")).toBe("my-agent-v2");
    const t = agentTexts([{ id: "my-agent", kind: "agent", price: "1000", verification: "verified" }], "active");
    expect(t["fleet-size"]).toBe("1");
    expect(JSON.parse(t["agent:my-agent"])).toMatchObject({ id: "my-agent", status: "active" });
  });

  it("shows only the signed-in user's own agents", async () => {
    const view = await fleetView(A);
    expect(view.agents).toEqual([]);
    expect(view.cfo.enabled).toBe(false);
  });
});

import { createUserDesk, fundUserDesk, getUserDesk, userDeskBooks, userDeskId, UserDeskError } from "../src/desk/userDesk.js";
import { deskNameOf } from "../src/fleet/childDesk.js";
import { getDeskState, setDeskState } from "../src/desk/solvency.js";
import { getService } from "../src/registry/store.js";

describe("a user's desk", () => {
  beforeEach(() => db.exec("DELETE FROM fleet_accounts; DELETE FROM services;"));

  it("has its own account, listing, name and state, apart from Autark's desk", async () => {
    await createAgentAccount(A, { create: async () => "0.0.601" });
    const desk = await createUserDesk(A, { create: async () => "0.0.602", verify: false });
    expect(desk).toMatchObject({ kind: "user", owner: A, accountId: "0.0.602" });
    expect(getUserDesk(A)?.serviceId).toBe(userDeskId(A));
    expect(getUserDesk(B)).toBeNull();
    expect(getService(desk.serviceId)).toMatchObject({ owner: A, payTo: "0.0.602" });
    const name = deskNameOf(desk);
    expect(name).toMatch(/^desk\..+\.autark\.eth$/);
    setDeskState({ status: "paused" }, name);
    expect(getDeskState(name).status).toBe("paused");
    expect(getDeskState().status).toBe("active");
    const books = await userDeskBooks(A);
    expect(books).toMatchObject({ agent: name, accountId: "0.0.602", serviceId: desk.serviceId });
    expect(await userDeskBooks(B)).toBeNull();
  });

  it("is created once, and funded only from the owner's wallet within a limit", async () => {
    await createAgentAccount(A, { create: async () => "0.0.601" });
    const first = await createUserDesk(A, { create: async () => "0.0.602", verify: false });
    const again = await createUserDesk(A, { create: async () => "0.0.999", verify: false });
    expect(again.accountId).toBe(first.accountId);
    const sent: any[] = [];
    const transfer = (async (t: any) => (sent.push(t), { outcome: "settled", transactionId: "0.0.1@1.2" })) as any;
    const balance = async (a: string) => (a === "0.0.601" ? toUnits(5) : 0n);
    await fundUserDesk(A, toUnits(1), { transfer, balance });
    expect(sent[0]).toMatchObject({ from: "0.0.601", to: "0.0.602", amount: toUnits(1) });
    await expect(fundUserDesk(A, toUnits(99), { transfer, balance })).rejects.toThrow(UserDeskError);
    await expect(fundUserDesk(A, toUnits(6), { transfer, balance })).rejects.toThrow(/holds/);
    await expect(fundUserDesk(B, 1n, { transfer, balance })).rejects.toThrow(/no desk/);
  });
});

import { knownTxs } from "../src/warden/account.js";
import { currentWarden, withWarden, type WardenCtx } from "../src/warden/ctx.js";
import { startProvision, UserWardenError, userWardenAvailable, wardenCtxFor } from "../src/warden/userWarden.js";

describe("a user's warden", () => {
  const ctx = (account: string): WardenCtx => ({ user: A, account: account as any, ownerKey: "", broadcasterKey: "", agentKey: "", resolver: "", isDefault: false });
  beforeEach(() => db.exec("DELETE FROM warden_txs; DELETE FROM warden_firms; DELETE FROM firm_ens;"));

  it("keeps each account's records apart, though their ids both start at 1", () => {
    const ins = db.prepare("INSERT INTO warden_txs (account, tx_id, kind, name, requested_at) VALUES (?, 1, 'text', ?, 'now')");
    ins.run("0xaaa", "a.autark.eth");
    ins.run("0xbbb", "b.autark.eth");
    expect(withWarden(ctx("0xAAA"), () => knownTxs().map((t) => t.name))).toEqual(["a.autark.eth"]);
    expect(withWarden(ctx("0xbbb"), () => knownTxs().map((t) => t.name))).toEqual(["b.autark.eth"]);
    expect(currentWarden().isDefault).toBe(true);
  });

  it("is not made without the server's keys, a claimed name, or before it is ready", () => {
    expect(userWardenAvailable()).toBe(false);
    expect(() => startProvision(A)).toThrow(UserWardenError);
    expect(() => wardenCtxFor(A)).toThrow(/not set up/);
  });
});
