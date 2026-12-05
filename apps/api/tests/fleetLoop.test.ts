import type { ResolvedAgent } from "@autark/ens";
import type { Hex } from "viem";
import { generatePrivateKey } from "viem/accounts";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { config } from "../src/config.js";
import { db } from "../src/db.js";
import { createFleetAccount, getFleetAccount } from "../src/fleet/accounts.js";
import { fleetListCall, setFleetWriter } from "../src/fleet/ensWrite.js";
import { approveProposal, listActions, propose } from "../src/fleet/governance.js";
import { setSpawnDeps } from "../src/fleet/loop.js";
import { setEnsReader, syncEnsFleet } from "../src/registry/ens.js";
import { getService, setVerification, upsertService } from "../src/registry/store.js";
import { nameEpoch } from "../src/registry/watcher.js";
import { service } from "./helpers.js";

const TOKEN = "0.0.429274"; // the test payment asset (vitest.config.ts)
const DESK_ACCOUNT = "0.0.7007";

/** The mirror node, for the accounts a test knows: their EVM alias and token balance. */
const mirror: Record<string, { evm: string; balance: bigint }> = {};
const stubMirror = () =>
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string | URL) => {
      const id = String(url).match(/\/accounts\/([^?/]+)/)?.[1];
      const a = id ? mirror[id] : undefined;
      if (!a) return new Response("{}", { status: 404 });
      return Response.json({ account: id, evm_address: a.evm, balance: { balance: 0, tokens: [{ token_id: TOKEN, balance: Number(a.balance) }] } });
    }),
  );

const agent = (over: Partial<ResolvedAgent> & { id: string }): ResolvedAgent => ({
  name: `${over.id}.autark.eth`,
  context: {
    id: over.id,
    name: over.id,
    category: "data",
    method: "GET",
    price: "1000",
    network: "hedera:testnet",
    asset: TOKEN,
    payTo: "0.0.1001",
    inputSchema: { type: "object" },
    outputSchema: { type: "object" },
  },
  endpoint: "http://seller.test/fx",
  mcpEndpoint: null,
  status: "active",
  payTo: "0.0.1001",
  paymentPreference: null,
  ownedAccounts: [],
  payeeConsented: null,
  registrations: [],
  problems: [],
  ...over,
});

let fx: ResolvedAgent;
let labels: string[];
let writes: { calls: Hex[]; what: string }[];

beforeAll(() => {
  const c = config as any;
  c.secretsKey = "ab".repeat(32);
  c.ens.parent = "autark.eth";
  c.travelBriefKey = generatePrivateKey();
  c.payTo.travelBrief = DESK_ACCOUNT;
});

beforeEach(async () => {
  db.exec("DELETE FROM services; DELETE FROM ens_names; DELETE FROM governance_proposals; DELETE FROM governance_actions; DELETE FROM fleet_accounts; DELETE FROM ens_name_epochs;");
  for (const k of Object.keys(mirror)) delete mirror[k];
  stubMirror();
  fx = agent({ id: "fx-rates", name: "fx.autark.eth", status: "insolvent", problems: ["status is insolvent"] });
  labels = ["fx", "desk"];
  setEnsReader({ fleet: async () => [fx], agent: async () => fx, labels: async () => labels });
  writes = [];
  setFleetWriter(async (calls, what) => {
    writes.push({ calls, what });
    return "0xfeed";
  });
  upsertService(service({ id: "fx-rates", payTo: "0.0.1001" }));
  await syncEnsFleet("autark.eth");
});

afterEach(() => {
  setEnsReader(null);
  setFleetWriter(null);
  setSpawnDeps(null);
  vi.unstubAllGlobals();
});

describe("repointing an insolvent name", () => {
  async function standby(balance = 5_000_000n) {
    const acc = await createFleetAccount({ serviceId: "fx-backup", label: "fx-backup", kind: "standby" }, { create: async () => "0.0.5005" });
    mirror["0.0.5005"] = { evm: acc.evm, balance };
    upsertService(service({ id: "fx-backup", payTo: "0.0.5005" }));
    setVerification("fx-backup", { verification: "verified", note: "ok" });
    return propose({ kind: "repoint", name: "fx.autark.eth", summary: "s", reason: "r", plan: { from: "fx-rates", to: "fx-backup", toPayTo: "0.0.5005", toPrice: "1000" } })!;
  }

  it("writes the replacement's records with its payee's consent, and starts the name's new epoch", async () => {
    const p = await standby();
    const done = await approveProposal(p.id, "tester");
    expect(done.status).toBe("executed");
    expect(writes).toHaveLength(1);
    expect(writes[0].calls.length).toBeGreaterThan(5); // context, endpoint, status, description, addr, preference, consent
    expect(nameEpoch("fx.autark.eth")).not.toBeNull();
    expect(listActions()[0]).toMatchObject({ verdict: "allowed", action: "repoint to fx-backup", chain: "sepolia", url: "https://sepolia.etherscan.io/tx/0xfeed" });
  });

  it("is rejected, unwritten, when the name recovered before approval", async () => {
    const p = await standby();
    fx = { ...fx, status: "active", problems: [] };
    expect((await approveProposal(p.id, "tester")).status).toBe("rejected");
    expect(writes).toEqual([]);
  });

  it("is rejected when the replacement is itself below the floor", async () => {
    const p = await standby(10n);
    expect(await approveProposal(p.id, "tester")).toMatchObject({ status: "rejected", error: expect.stringMatching(/below the floor/) });
  });

  it("is rejected when the held key is not the payee's own", async () => {
    const p = await standby();
    mirror["0.0.5005"].evm = "0x000000000000000000000000000000000000dead";
    expect(await approveProposal(p.id, "tester")).toMatchObject({ status: "rejected", error: expect.stringMatching(/not the key of its payee/) });
    expect(writes).toEqual([]);
  });
});

describe("spawning a child desk", () => {
  let child = 0n;
  let transfers: { to: string; amount: bigint }[];

  beforeEach(() => {
    child = 0n;
    transfers = [];
    setSpawnDeps({
      create: async () => "0.0.8008",
      balance: async (a) => (a === DESK_ACCOUNT ? 10_000_000n : child),
      transfer: async (o) => {
        transfers.push({ to: o.to, amount: o.amount });
        child += o.amount;
        return { outcome: "settled", transactionId: "0.0.1@1.2" };
      },
      registerListing: async (acc) => {
        mirror[acc.accountId] = { evm: acc.evm, balance: child };
        upsertService(service({ id: acc.serviceId, name: "desk-2", category: "inference", payTo: acc.accountId, endpoint: "http://localhost:4021/sellers/d/desk-2/brief", owner: "fleet" }));
        setVerification(acc.serviceId, { verification: "verified", note: "ok" });
        return getService(acc.serviceId)!;
      },
    });
  });

  const file = () => propose({ kind: "spawn", name: "desk-2.autark.eth", summary: "s", reason: "r", plan: { parent: "desk.autark.eth", label: "desk-2", serviceId: "desk-2", seed: "2000000" } })!;

  it("creates the child's account, seeds it from the desk, and adds its name to the fleet in one write", async () => {
    const done = await approveProposal(file().id, "tester");
    expect(done).toMatchObject({ status: "executed" });
    expect(getFleetAccount("desk-2")).toMatchObject({ accountId: "0.0.8008", kind: "child", parent: "desk.autark.eth" });
    expect(transfers).toEqual([{ to: "0.0.8008", amount: 2_000_000n }]);
    expect(writes).toHaveLength(1);
    expect(writes[0].calls).toContain(fleetListCall(["fx", "desk", "desk-2"]));
    expect(listActions().map((a) => a.action).reverse()).toEqual(["account 0.0.8008 created", expect.stringMatching(/^seeded 2(\.0+)? /), "name written, added to the fleet"]);
  });

  it("does not pay the seed twice when a failed spawn is tried again", async () => {
    setSpawnDeps({
      create: async () => "0.0.8009",
      balance: async (a) => (a === DESK_ACCOUNT ? 10_000_000n : child),
      transfer: async (o) => {
        child += o.amount;
        return { outcome: "settled", transactionId: "0.0.1@1.2" };
      },
      registerListing: async () => {
        throw new Error("probe timed out");
      },
    });
    expect((await approveProposal(file().id, "tester")).status).toBe("failed");
    expect(child).toBe(2_000_000n);
    let paidAgain = false;
    setSpawnDeps({
      create: async () => "0.0.9999", // never called: the account exists
      balance: async (a) => (a === DESK_ACCOUNT ? 10_000_000n : child),
      transfer: async () => {
        paidAgain = true;
        return { outcome: "settled", transactionId: "x" };
      },
      registerListing: async (acc) => {
        mirror[acc.accountId] = { evm: acc.evm, balance: child };
        upsertService(service({ id: acc.serviceId, name: "desk-2", payTo: acc.accountId, owner: "fleet" }));
        setVerification(acc.serviceId, { verification: "verified", note: "ok" });
        return getService(acc.serviceId)!;
      },
    });
    const retried = await approveProposal(file().id, "tester");
    expect(retried.error).toBeNull();
    expect(retried.status).toBe("executed");
    expect(paidAgain).toBe(false);
    expect(getFleetAccount("desk-2")?.accountId).toBe("0.0.8009");
  });

  it("is rejected when the label was taken, or when seeding would eat the desk's reserve", async () => {
    labels = ["fx", "desk", "desk-2"];
    expect((await approveProposal(file().id, "tester")).status).toBe("rejected");
    labels = ["fx", "desk"];
    setSpawnDeps({ create: async () => "0.0.8008", balance: async (a) => (a === DESK_ACCOUNT ? 6_000_000n : 0n) });
    expect(await approveProposal(file().id, "tester")).toMatchObject({ status: "rejected", error: expect.stringMatching(/would leave less than/) });
    expect(writes).toEqual([]);
  });
});
