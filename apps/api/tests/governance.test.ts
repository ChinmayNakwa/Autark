import type { AutarkEvent } from "@autark/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { db } from "../src/db.js";
import { getDeskState, refreshAfterJob, setDeskState } from "../src/desk/solvency.js";
import {
  GovernanceError,
  Rejection,
  approveProposal,
  cancelProposal,
  expireProposals,
  getProposal,
  listActions,
  propose,
  setExecutor,
} from "../src/fleet/governance.js";
import { type PruneInput, nextChildLabel, planPrune, planSpawn } from "../src/fleet/loop.js";
import { lastPublishedStatus, publishSellerStatuses, sellerStatus } from "../src/fleet/sellerStatus.js";
import type { ServiceWithReputation } from "../src/registry/store.js";
import { upsertService } from "../src/registry/store.js";
import { claimsSince } from "../src/registry/watcher.js";
import { fxInput, fxOutput } from "../src/sellers/schemas.js";
import { service } from "./helpers.js";

const NOW = Date.parse("2026-12-05T12:00:00Z");
const MIN = 60_000;

const svc = (over: Partial<ServiceWithReputation> & { id: string }): ServiceWithReputation =>
  ({
    ...service({ id: over.id, name: over.id, inputSchema: fxInput, outputSchema: fxOutput, verification: "verified" }),
    reputation: { attempts: 1, successes: 1, successRate: 1, medianLatencyMs: 10, score: 1, isNew: false },
    ...over,
  }) as ServiceWithReputation;

const pruneInput = (over: Partial<PruneInput> = {}): PruneInput => ({
  members: [{ name: "fx.autark.eth", status: "insolvent", serviceId: "fx-rates" }],
  insolventSince: () => NOW - 11 * MIN,
  listings: [svc({ id: "fx-rates" }), svc({ id: "junk-fx" }), svc({ id: "fx-backup", payTo: "0.0.5005" })],
  fleetServiceIds: new Set(["fx-rates"]),
  adversarial: new Set(["junk-fx"]),
  canSign: (id) => id !== "junk-fx",
  open: new Set(),
  nowMs: NOW,
  pruneAfterMs: 10 * MIN,
  parent: "autark.eth",
  ...over,
});

describe("prune planning", () => {
  it("proposes repointing an insolvent name to the best listing that does the same job", () => {
    const { proposals } = planPrune(pruneInput());
    expect(proposals).toHaveLength(1);
    expect(proposals[0]).toMatchObject({ kind: "repoint", name: "fx.autark.eth", plan: { from: "fx-rates", to: "fx-backup", toPayTo: "0.0.5005" } });
  });

  it("waits a full period after the name went insolvent, and leaves active names alone", () => {
    const early = planPrune(pruneInput({ insolventSince: () => NOW - 3 * MIN }));
    expect(early.proposals).toEqual([]);
    expect(early.watching[0]).toMatchObject({ name: "fx.autark.eth", dueAt: new Date(NOW + 7 * MIN).toISOString(), replacement: "fx-backup" });
    expect(planPrune(pruneInput({ members: [{ name: "fx.autark.eth", status: "active", serviceId: "fx-rates" }] }))).toEqual({ proposals: [], watching: [] });
  });

  it("never picks a demo bad actor, a fleet member, an unverified listing, one whose key it lacks, or another job", () => {
    const only = (s: ServiceWithReputation, over: Partial<PruneInput> = {}) => planPrune(pruneInput({ listings: [svc({ id: "fx-rates" }), s], ...over })).proposals[0];
    expect(only(svc({ id: "junk-fx" })).kind).toBe("retire");
    expect(only(svc({ id: "fx-backup" }), { fleetServiceIds: new Set(["fx-rates", "fx-backup"]) }).kind).toBe("retire");
    expect(only(svc({ id: "fx-backup", verification: "mismatch" })).kind).toBe("retire");
    expect(only(svc({ id: "fx-backup" }), { canSign: () => false }).kind).toBe("retire");
    expect(only(svc({ id: "fx-backup", inputSchema: { type: "object" } })).kind).toBe("retire");
  });

  it("with no replacement, proposes dropping the name from the fleet", () => {
    const { proposals } = planPrune(pruneInput({ listings: [svc({ id: "fx-rates" })] }));
    expect(proposals[0]).toMatchObject({ kind: "retire", name: "fx.autark.eth", plan: { label: "fx", from: "fx-rates" } });
  });

  it("files nothing for a name that already has a proposal waiting", () => {
    const r = planPrune(pruneInput({ open: new Set(["fx.autark.eth"]) }));
    expect(r.proposals).toEqual([]);
    expect(r.watching[0].note).toMatch(/waiting for review/);
  });
});

describe("spawn planning", () => {
  const settings = { spawnAfterJobs: 5, spawnSeed: 2_000_000n, spawnReserve: 5_000_000n, spawnMax: 2 };
  const base = {
    desk: { name: "desk.autark.eth", status: "active" },
    deskBalance: 10_000_000n,
    jobsSince: 5,
    children: 0,
    labelsInUse: new Set(["fx", "desk"]),
    open: new Set<string>(),
    parent: "autark.eth",
    settings,
  };

  it("proposes a funded child once the desk has enough paid jobs and float", () => {
    const { proposal } = planSpawn(base);
    expect(proposal).toMatchObject({ kind: "spawn", name: "desk-2.autark.eth", plan: { parent: "desk.autark.eth", label: "desk-2", seed: "2000000" } });
  });

  it("holds off for too few jobs, too little float, a paused desk, or the most children allowed", () => {
    expect(planSpawn({ ...base, jobsSince: 4 }).progress.note).toMatch(/4 of 5 paid jobs/);
    expect(planSpawn({ ...base, deskBalance: 6_999_999n }).proposal).toBeNull();
    expect(planSpawn({ ...base, desk: { name: "desk.autark.eth", status: "paused" } }).proposal).toBeNull();
    expect(planSpawn({ ...base, children: 2 }).proposal).toBeNull();
    expect(planSpawn({ ...base, open: new Set(["desk-2.autark.eth"]) }).proposal).toBeNull();
  });

  it("takes the next free desk-N label", () => {
    expect(nextChildLabel(new Set(["desk", "desk-2"]))).toBe("desk-3");
    expect(planSpawn({ ...base, labelsInUse: new Set(["desk", "desk-2"]) }).proposal?.name).toBe("desk-3.autark.eth");
  });
});

describe("the review queue", () => {
  beforeEach(() => {
    db.exec("DELETE FROM governance_proposals; DELETE FROM governance_actions;");
  });
  afterEach(() => setExecutor("retire", null));

  const file = () => propose({ kind: "retire", name: "fx.autark.eth", summary: "drop fx", reason: "insolvent", plan: { label: "fx", from: "fx-rates" } }, NOW);

  it("keeps one open proposal per name", () => {
    expect(file()?.status).toBe("pending");
    expect(file()).toBeNull();
  });

  it("carries out an approved proposal once; a second approval is refused", async () => {
    let runs = 0;
    setExecutor("retire", async () => {
      runs++;
    });
    const p = file()!;
    expect((await approveProposal(p.id, "tester", NOW)).status).toBe("executed");
    expect(runs).toBe(1);
    await expect(approveProposal(p.id, "tester", NOW)).rejects.toThrow(GovernanceError);
    expect(getProposal(p.id)?.decidedBy).toBe("tester");
  });

  it("a proposal that no longer holds is rejected, and the rejection is logged", async () => {
    setExecutor("retire", async () => {
      throw new Rejection("fx.autark.eth is active now, no longer insolvent");
    });
    const p = await approveProposal(file()!.id, "tester", NOW);
    expect(p).toMatchObject({ status: "rejected", error: expect.stringMatching(/no longer insolvent/) });
    expect(listActions()[0]).toMatchObject({ verdict: "rejected", name: "fx.autark.eth", reason: expect.stringMatching(/no longer insolvent/) });
  });

  it("a failure that is not a rejection marks the proposal failed", async () => {
    setExecutor("retire", async () => {
      throw new Error("rpc down");
    });
    expect((await approveProposal(file()!.id, "tester", NOW)).status).toBe("failed");
  });

  it("cancelling is logged as rejected by a person; expired proposals cannot be approved", async () => {
    const p = file()!;
    expect(cancelProposal(p.id, "tester").status).toBe("cancelled");
    expect(listActions()[0]).toMatchObject({ verdict: "rejected", reason: "cancelled by tester" });
    const q = file()!;
    expect(expireProposals(NOW + 25 * 3_600_000)).toBe(1);
    expect(getProposal(q.id)?.status).toBe("expired");
    await expect(approveProposal(q.id, "tester")).rejects.toThrow(/expired, not pending/);
  });
});

describe("statuses after a name changes hands", () => {
  const status = (agent: string, s: string, ts: string): AutarkEvent => ({ v: 1, ts, agent, kind: "status", status: s, runwayHours: 0, balanceUnits: "1" }) as AutarkEvent;

  it("drops a name's claims from before it was repointed", () => {
    const events = [status("fx.autark.eth", "insolvent", "2026-12-05T11:00:00Z"), status("city.autark.eth", "insolvent", "2026-12-05T11:00:00Z")];
    const since = (n: string) => (n === "fx.autark.eth" ? Date.parse("2026-12-05T11:30:00Z") : null);
    expect(claimsSince(events, since).map((e) => e.agent)).toEqual(["city.autark.eth"]);
    expect(claimsSince([...events, status("fx.autark.eth", "active", "2026-12-05T11:40:00Z")], since)).toHaveLength(2);
  });
});

describe("sellers' own statuses", () => {
  beforeEach(() => {
    db.exec("DELETE FROM services; DELETE FROM ens_names; DELETE FROM desk_events;");
    upsertService(service({ id: "fx-rates", payTo: "0.0.1001" }));
    upsertService(service({ id: "travel-brief", name: "desk", payTo: "0.0.1002" }));
    for (const [id, name, payTo] of [
      ["fx-rates", "fx.autark.eth", "0.0.1001"],
      ["travel-brief", "desk.autark.eth", "0.0.1002"],
    ])
      db.prepare("INSERT INTO ens_names (service_id,name,pay_to,price,endpoint,problems,checked_at) VALUES (?,?,?,?,?,?,?)").run(id, name, payTo, "1", "http://x/y", "[]", "t");
  });

  it("is insolvent below the floor", () => {
    expect(sellerStatus(999n, 1000n)).toBe("insolvent");
    expect(sellerStatus(1000n, 1000n)).toBe("active");
  });

  it("publishes only when it changes, and never for the desk, which keeps its own books", async () => {
    let balance = 5_000_000n;
    const deps = { balance: async () => balance, floor: 1_000_000n };
    const first = await publishSellerStatuses(deps);
    expect(first.map((r) => [r.name, r.status, r.published])).toEqual([["fx.autark.eth", "active", true]]);
    expect((await publishSellerStatuses(deps))[0].published).toBe(false);
    balance = 10n;
    expect((await publishSellerStatuses(deps))[0]).toMatchObject({ status: "insolvent", published: true });
    expect(lastPublishedStatus("fx.autark.eth")).toBe("insolvent");
    expect(lastPublishedStatus("desk.autark.eth")).toBeNull();
  });
});

describe("child desks keep their own state", () => {
  afterEach(() => setDeskState({ status: "active", priceBps: 100, note: "test reset" }));

  it("a child's pause or insolvency leaves the main desk alone", () => {
    setDeskState({ status: "active", priceBps: 100, note: "test reset" });
    refreshAfterJob(0n, 3_000n, "desk-2.autark.eth");
    expect(getDeskState("desk-2.autark.eth").status).toBe("insolvent");
    expect(getDeskState().status).toBe("active");
    expect(getDeskState("desk-3.autark.eth")).toMatchObject({ status: "active", priceBps: 100 });
  });
});
