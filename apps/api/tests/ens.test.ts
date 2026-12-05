import type { ResolvedAgent } from "@autark/ens";
import { BudgetLedger } from "@autark/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { config } from "../src/config.js";
import { db } from "../src/db.js";
import { ensRefusal, ensRows, fleetView, setEnsReader, syncEnsFleet } from "../src/registry/ens.js";
import { getService, upsertService } from "../src/registry/store.js";
import { SafePayer } from "../src/x402/safePayer.js";
import { accept, challenge402, service } from "./helpers.js";

const agent = (over: Partial<ResolvedAgent> & { id?: string; price?: string } = {}): ResolvedAgent => {
  const { id = "test-fx", price = "1000", ...rest } = over;
  return {
    name: "fx.autark.eth",
    context: {
      id,
      name: "fx",
      category: "data",
      method: "GET",
      price,
      network: "hedera:testnet",
      asset: "0.0.0",
      payTo: rest.payTo ?? "0.0.1001",
      inputSchema: { type: "object" },
      outputSchema: { type: "object" },
    },
    endpoint: "http://seller.test/fx",
    mcpEndpoint: null,
    status: "active",
    payTo: "0.0.1001",
    paymentPreference: [{ chainType: 0, chainId: 296, address: null }],
    ownedAccounts: [],
    payeeConsented: null,
    registrations: [],
    problems: [],
    ...rest,
  };
};

let fleet: ResolvedAgent[];
let live: Record<string, ResolvedAgent | Error>;

beforeEach(() => {
  db.exec("DELETE FROM services; DELETE FROM ens_names; DELETE FROM ledger;");
  upsertService(service());
  fleet = [agent()];
  live = {};
  setEnsReader({
    fleet: async () => fleet,
    agent: async (name) => {
      const v = live[name] ?? fleet.find((a) => a.name === name);
      if (v instanceof Error) throw v;
      if (!v) throw new Error(`no ${name}`);
      return v;
    },
  });
});

afterEach(() => {
  setEnsReader(null);
  vi.unstubAllGlobals();
});

describe("ENS fleet sync", () => {
  it("records which listing a name stands for, and leaves an unchanged listing alone", async () => {
    const s = await syncEnsFleet("autark.eth");
    expect(s).toEqual({ names: 1, updated: [], problems: [] });
    expect(getService("test-fx")?.ens).toEqual({ name: "fx.autark.eth", problems: [] });
    expect(getService("test-fx")?.verification).toBe("unchecked"); // as seeded; not touched
  });

  it("repointing the name moves the listing: new payee, price and endpoint, and it is probed again", async () => {
    const fetchMock = vi.fn(async () => challenge402(accept({ payTo: "0.0.2002", amount: "1500" })));
    vi.stubGlobal("fetch", fetchMock);
    fleet = [agent({ payTo: "0.0.2002", price: "1500", endpoint: "http://seller-v2.test/fx" })];
    const s = await syncEnsFleet("autark.eth");
    expect(s.updated).toEqual(["fx.autark.eth"]);
    // Probed at its new endpoint during the sync, so it can be hired at once instead of staying unchecked until a restart.
    expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toMatch(/^http:\/\/seller-v2\.test\/fx/);
    expect(getService("test-fx")).toMatchObject({ payTo: "0.0.2002", price: "1500", endpoint: "http://seller-v2.test/fx", verification: "verified" });
  });

  it("a moved listing whose new endpoint contradicts the name is marked a mismatch by the re-probe", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => challenge402(accept({ payTo: "0.0.666", amount: "1500" }))));
    fleet = [agent({ payTo: "0.0.2002", price: "1500", endpoint: "http://seller-v2.test/fx" })];
    await syncEnsFleet("autark.eth");
    expect(getService("test-fx")?.verification).toBe("mismatch");
  });

  it("an unchanged listing is not probed", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await syncEnsFleet("autark.eth");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("a name whose records disagree does not move the listing, and its problems are kept", async () => {
    fleet = [agent({ payTo: "0.0.666", problems: ["payment address is 0.0.666 but agent-context says 0.0.1001"] })];
    const s = await syncEnsFleet("autark.eth");
    expect(s.updated).toEqual([]);
    expect(s.problems[0].name).toBe("fx.autark.eth");
    expect(getService("test-fx")?.payTo).toBe("0.0.1001");
    expect(getService("test-fx")?.ens?.problems[0]).toMatch(/0.0.666/);
  });

  it("names a listing the marketplace does not have: reported, nothing created; a name that left the fleet is dropped", async () => {
    await syncEnsFleet("autark.eth");
    fleet = [agent({ id: "nope", name: "ghost.autark.eth" })];
    const s = await syncEnsFleet("autark.eth");
    expect(s.problems[0].problems[0]).toMatch(/does not have/);
    expect(ensRows()).toHaveLength(0);
    expect(getService("test-fx")?.ens).toBeUndefined();
  });
});

describe("before paying a fleet member", () => {
  it("passes when the name's live record names the listing's payee; listings outside the fleet are not checked", async () => {
    expect(await ensRefusal(getService("test-fx")!)).toBeNull(); // not in the fleet yet
    await syncEnsFleet("autark.eth");
    expect(await ensRefusal(getService("test-fx")!)).toBeNull();
  });

  it("refuses when the name was repointed since the last sync (the listing still pays the old payee)", async () => {
    await syncEnsFleet("autark.eth");
    live["fx.autark.eth"] = agent({ payTo: "0.0.2002" });
    setEnsReader({ fleet: async () => fleet, agent: async (n) => live[n] as ResolvedAgent }); // also clears the cache
    expect(await ensRefusal(getService("test-fx")!)).toMatch(/names 0.0.2002 as its payee, but this listing pays 0.0.1001/);
  });

  it("refuses a paused or broken name", async () => {
    await syncEnsFleet("autark.eth");
    setEnsReader({ fleet: async () => fleet, agent: async () => agent({ status: "insolvent", problems: ["status is insolvent"] }) });
    expect(await ensRefusal(getService("test-fx")!)).toMatch(/cannot be hired: status is insolvent/);
  });

  it("when Sepolia cannot be read, the last sync decides", async () => {
    await syncEnsFleet("autark.eth");
    setEnsReader({ fleet: async () => fleet, agent: async () => Promise.reject(new Error("rpc down")) });
    expect(await ensRefusal(getService("test-fx")!)).toBeNull();
    db.prepare("UPDATE services SET pay_to = '0.0.9999' WHERE id = 'test-fx'").run();
    expect(await ensRefusal(getService("test-fx")!)).toMatch(/names 0.0.1001 as its payee, but this listing pays 0.0.9999/);
  });

  it("the payer refuses a swapped payee before signing anything, and says so in the ledger", async () => {
    await syncEnsFleet("autark.eth");
    db.prepare("UPDATE services SET pay_to = '0.0.6666' WHERE id = 'test-fx'").run(); // someone changed the listing, not the name
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const payer = new SafePayer(`0x${"11".repeat(32)}`, undefined, "0.0.5000");
    const r = await payer.call(getService("test-fx")!, {}, { budget: new BudgetLedger(10_000n) });
    expect(r).toMatchObject({ status: "refused", paid: 0n });
    expect(r.reason).toMatch(/^ens: fx.autark.eth names 0.0.1001/);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(db.prepare("SELECT status, reason FROM ledger").get()).toMatchObject({ status: "refused" });
  });
});

describe("fleet page", () => {
  it("shows each name's records, whether its listing follows it, and the payments the ENS check refused", async () => {
    const reg = { agentRegistry: "eip155:296:0x8004A818BFB912233c491871b3d84c89A494BD9e", agentId: "259" };
    fleet = [
      agent({
        ownedAccounts: [{ address: "0xA1c74d859f70C0c899aF040C7E1Ae35925D5213D", verified: true, expiresAt: 1_900_000_000 }],
        payeeConsented: true,
        registrations: [{ ...reg, ensRecord: true, registryNamesThis: true, owner: "0xA1c74d859f70C0c899aF040C7E1Ae35925D5213D", agentWallet: null, verified: true }],
      }),
    ];
    await syncEnsFleet("autark.eth");
    expect(fleetView().members[0]).toMatchObject({
      payeeConsented: true,
      ownedAccounts: [{ address: "0xA1c74d859f70C0c899aF040C7E1Ae35925D5213D", verified: true, expiresAt: 1_900_000_000 }],
      registrations: [{ ...reg, ensRecord: true, registryNamesThis: true, verified: true }],
    });
    let v = fleetView();
    expect(v.members).toHaveLength(1);
    expect(v.members[0]).toMatchObject({
      name: "fx.autark.eth",
      serviceId: "test-fx",
      payTo: "0.0.1001",
      status: "active",
      acceptsAssets: ["Hedera testnet native"],
      listing: { payTo: "0.0.1001", follows: true },
      sales: { calls: 0, paid: "0" },
    });
    expect(v.readAt).not.toBeNull();

    db.prepare("UPDATE services SET pay_to = '0.0.6666' WHERE id = 'test-fx'").run();
    const payer = new SafePayer(`0x${"11".repeat(32)}`, undefined, "0.0.5000");
    await payer.call(getService("test-fx")!, {}, { budget: new BudgetLedger(10_000n) });
    v = fleetView();
    expect(v.members[0].listing).toMatchObject({ payTo: "0.0.6666", follows: false });
    expect(v.refusals).toHaveLength(1);
    expect(v.refusals[0]).toMatchObject({ serviceId: "test-fx", reason: expect.stringMatching(/^ens: fx.autark.eth names 0.0.1001/) });
  });
});

describe("a process that has not read the fleet yet", () => {
  const ens = config.ens as { parent: string; rpc: string };
  const saved = { parent: ens.parent, rpc: ens.rpc };
  beforeEach(() => {
    // ENS on, as in a script started with the API's .env, and nothing read yet: the case that paid a paused agent.
    ens.parent = "autark.eth";
    ens.rpc = "http://sepolia.test";
    db.exec("DELETE FROM ens_names");
  });
  afterEach(() => {
    ens.parent = saved.parent;
    ens.rpc = saved.rpc;
  });

  it("reads the fleet before deciding, so a paused member is still refused", async () => {
    setEnsReader({ fleet: async () => [agent({ status: "paused", problems: ["status is paused"] })], agent: async () => agent({ status: "paused", problems: ["status is paused"] }) });
    expect(await ensRefusal({ id: "test-fx", payTo: "0.0.1001" })).toMatch(/fx.autark.eth cannot be hired: status is paused/);
    expect(ensRows().map((r) => r.service_id)).toEqual(["test-fx"]);
  });

  it("refuses when the fleet cannot be read and no earlier read says who is in it, then retries", async () => {
    let reads = 0;
    setEnsReader({
      fleet: async () => {
        reads++;
        if (reads === 1) throw new Error("sepolia down");
        return [agent()];
      },
      agent: async () => agent(),
    });
    expect(await ensRefusal({ id: "test-fx", payTo: "0.0.1001" })).toMatch(/could not be read \(sepolia down\).*nothing was signed/);
    expect(await ensRefusal({ id: "test-fx", payTo: "0.0.1001" })).toBeNull();
    expect(reads).toBe(2);
  });

  it("checks a listing this database does not hold against the names it read", async () => {
    db.exec("DELETE FROM services");
    const paused = agent({ id: "remote-desk", name: "brief.autark.eth", status: "paused", problems: ["status is paused"] });
    setEnsReader({ fleet: async () => [paused], agent: async () => paused });
    expect(await ensRefusal({ id: "remote-desk", payTo: "0.0.1001" })).toMatch(/brief.autark.eth cannot be hired: status is paused/);
    expect(await ensRefusal({ id: "someone-else", payTo: "0.0.1001" })).toBeNull();
  });

  it("one read serves every payment waiting on it", async () => {
    let reads = 0;
    setEnsReader({ fleet: async () => (reads++, [agent()]), agent: async () => agent() });
    await Promise.all([1, 2, 3].map(() => ensRefusal({ id: "test-fx", payTo: "0.0.1001" })));
    expect(reads).toBe(1);
  });
});
