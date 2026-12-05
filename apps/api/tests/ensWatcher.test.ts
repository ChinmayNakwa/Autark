import type { AutarkEvent } from "@autark/core";
import type { ResolvedAgent } from "@autark/ens";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readLedger } from "../src/cfo/ledger.js";
import { config } from "../src/config.js";
import { db } from "../src/db.js";
import { publishStatus } from "../src/desk/hcs.js";
import { setEnsReader } from "../src/registry/ens.js";
import { latestClaims, type LastWrite, MIN_GAP_MS, planWrites, setStatusWriter, type StatusClaim, WriteError, watchOnce } from "../src/registry/watcher.js";

const NOW = Date.parse("2026-12-05T12:00:00Z");
const BRIEF = "brief.autark.eth";

const status = (agent: string, s: string, ts: string, runwayHours = 10): AutarkEvent =>
  ({ v: 1, ts, agent, kind: "status", status: s, runwayHours, balanceUnits: "1" }) as AutarkEvent;
const claim = (s: StatusClaim["status"], agent = BRIEF): Map<string, StatusClaim> => new Map([[agent, { agent, status: s, ts: "2026-12-05T11:59:00Z", runwayHours: 0.5 }]]);
const noWrite = () => null;

describe("latestClaims", () => {
  it("keeps each agent's latest status and ignores anything else", () => {
    const c = latestClaims(
      [
        status(BRIEF, "active", "2026-12-05T10:00:00Z"),
        { v: 1, ts: "2026-12-05T10:30:00Z", agent: BRIEF, kind: "cogs", amountUnits: "1", asset: "0.0.0", counterparty: "x", txId: "t", jobId: "j" },
        status(BRIEF, "paused", "2026-12-05T11:00:00Z"),
        status("fx.autark.eth", "insolvent", "2026-12-05T09:00:00Z"),
        status(BRIEF, "dancing", "2026-12-05T11:30:00Z"),
      ],
      NOW,
    );
    expect(c.get(BRIEF)?.status).toBe("paused");
    expect(c.get("fx.autark.eth")?.status).toBe("insolvent");
  });

  it("ignores a claim dated in the future and an older one that arrives later", () => {
    const c = latestClaims([status(BRIEF, "paused", "2026-12-05T11:00:00Z"), status(BRIEF, "active", "2026-12-05T10:00:00Z"), status(BRIEF, "insolvent", "2026-12-06T00:00:00Z")], NOW);
    expect(c.get(BRIEF)?.status).toBe("paused");
  });
});

describe("planWrites", () => {
  const fleet = (s: string | null) => [{ name: BRIEF, status: s }];

  it("writes a pause at once, and nothing when the name already agrees", () => {
    expect(planWrites(claim("paused"), fleet("active"), noWrite, NOW, MIN_GAP_MS).writes).toMatchObject([{ name: BRIEF, from: "active", to: "paused" }]);
    expect(planWrites(claim("paused"), fleet("paused"), noWrite, NOW, MIN_GAP_MS)).toEqual({ writes: [], skips: [] });
    expect(planWrites(claim("active"), fleet(null), noWrite, NOW, MIN_GAP_MS)).toEqual({ writes: [], skips: [] });
  });

  it("writes a pause even right after the last change", () => {
    const last: LastWrite = { atMs: NOW - 10_000, to: "active", ok: true };
    expect(planWrites(claim("insolvent"), fleet("active"), () => last, NOW, MIN_GAP_MS).writes).toHaveLength(1);
  });

  it("waits before flipping back to active soon after a change", () => {
    const last: LastWrite = { atMs: NOW - 60_000, to: "paused", ok: true };
    const p = planWrites(claim("active"), fleet("paused"), () => last, NOW, MIN_GAP_MS);
    expect(p.writes).toEqual([]);
    expect(p.skips[0].reason).toMatch(/waiting 5 min/);
    expect(planWrites(claim("active"), fleet("paused"), () => last, NOW + MIN_GAP_MS, MIN_GAP_MS).writes).toHaveLength(1);
  });

  it("never overwrites replaced-by, and leaves names outside the fleet alone", () => {
    expect(planWrites(claim("paused"), fleet("replaced-by:brief2.autark.eth"), noWrite, NOW, MIN_GAP_MS).skips[0].reason).toMatch(/set by a person/);
    expect(planWrites(claim("paused", "evil.example.eth"), fleet("active"), noWrite, NOW, MIN_GAP_MS).skips[0].reason).toMatch(/not a name in the fleet/);
  });

  it("does not retry a failed write every pass", () => {
    const last: LastWrite = { atMs: NOW - 30_000, to: "paused", ok: false };
    expect(planWrites(claim("paused"), fleet("active"), () => last, NOW, MIN_GAP_MS).skips[0].reason).toMatch(/failed/);
    expect(planWrites(claim("paused"), fleet("active"), () => last, NOW + MIN_GAP_MS, MIN_GAP_MS).writes).toHaveLength(1);
  });
});

describe("watchOnce", () => {
  let onChain: Record<string, string | null>;
  let sent: { name: string; status: string }[];
  const agent = (name: string): ResolvedAgent => ({
    name,
    context: null,
    endpoint: null,
    mcpEndpoint: null,
    status: onChain[name] as ResolvedAgent["status"],
    payTo: null,
    paymentPreference: null,
    ownedAccounts: [],
    payeeConsented: null,
    registrations: [],
    problems: onChain[name] && onChain[name] !== "active" ? [`status is ${onChain[name]}`] : [],
  });

  beforeEach(() => {
    db.exec("DELETE FROM desk_events; DELETE FROM ens_status_writes;");
    onChain = { [BRIEF]: "active", "fx.autark.eth": "active" };
    sent = [];
    setEnsReader({ fleet: async () => Object.keys(onChain).map(agent), agent: async (n) => agent(n) });
    setStatusWriter(async (name, s) => {
      sent.push({ name, status: s });
      onChain[name] = s;
      return "0xfeed";
    });
  });
  afterEach(() => {
    setEnsReader(null);
    setStatusWriter(null);
  });

  it("copies a published pause onto the name and records the transaction", async () => {
    await publishStatus({ agent: BRIEF, status: "paused", runwayHours: 0.5, balanceUnits: "10" });
    const run = await watchOnce();
    expect(run.ledger.source).toBe("local");
    expect(sent).toEqual([{ name: BRIEF, status: "paused" }]);
    expect(run.written).toEqual([{ name: BRIEF, from: "active", to: "paused", tx: "0xfeed" }]);
    // The next pass sees the name already agrees and sends nothing.
    expect((await watchOnce()).written).toEqual([]);
    expect(sent).toHaveLength(1);
  });

  it("skips a write when the name changed since the fleet was read", async () => {
    await publishStatus({ agent: BRIEF, status: "paused", runwayHours: 0.5, balanceUnits: "10" });
    await watchOnce(); // reads the fleet (active) and writes paused
    onChain[BRIEF] = "replaced-by:brief2.autark.eth";
    await publishStatus({ agent: BRIEF, status: "insolvent", runwayHours: 0, balanceUnits: "0" });
    const run = await watchOnce();
    expect(run.written).toEqual([]);
    expect(run.skips.some((s) => /set by a person/.test(s.reason))).toBe(true);
  });

  it("records a failed write with its transaction", async () => {
    setStatusWriter(async () => {
      throw new WriteError("reverted", "0xdead");
    });
    await publishStatus({ agent: BRIEF, status: "insolvent", runwayHours: 0, balanceUnits: "0" });
    const run = await watchOnce();
    expect(run.failed).toEqual([{ name: BRIEF, to: "insolvent", error: "reverted", tx: "0xdead" }]);
    expect(db.prepare("SELECT ok, tx_hash FROM ens_status_writes").get()).toEqual({ ok: 0, tx_hash: "0xdead" });
  });
});

describe("readLedger trusts only the fleet's publishers", () => {
  it("skips messages paid for by anyone else", async () => {
    const saved = config.hcs.ledgerTopic;
    (config.hcs as { ledgerTopic: string }).ledgerTopic = "0.0.42";
    const msg = (seq: number, payer: string, s: string) => ({
      sequence_number: seq,
      payer_account_id: payer,
      message: Buffer.from(JSON.stringify(status(BRIEF, s, new Date(NOW + seq * 1000).toISOString()))).toString("base64"),
    });
    const fetchFn = (async () =>
      new Response(JSON.stringify({ messages: [msg(3, "0.0.666", "active"), msg(2, "0.0.7", "paused"), msg(1, "0.0.666", "active")], links: {} }))) as typeof fetch;
    try {
      const r = await readLedger({ sinceMs: NOW, fetchFn, publishers: ["0.0.7"] });
      expect(r.untrusted).toBe(2);
      expect(latestClaims(r.events, NOW + 10_000).get(BRIEF)?.status).toBe("paused");
    } finally {
      (config.hcs as { ledgerTopic: string }).ledgerTopic = saved;
    }
  });
});
