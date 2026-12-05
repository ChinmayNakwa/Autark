import type { ResolvedAgent } from "@autark/ens";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { config } from "../src/config.js";
import { db } from "../src/db.js";
import { asDesk, DESK_AGENT, publishStatus } from "../src/desk/hcs.js";
import { setEnsReader } from "../src/registry/ens.js";
import { setStatusWriter, watchOnce } from "../src/registry/watcher.js";
import { endpointBlockedReason, isOwnSeller, localEndpoint } from "../src/x402/endpointGuard.js";

const PUBLIC = "https://autark-demo.ngrok-free.app";
const saved = { ens: process.env.ENS_ENDPOINT_BASE, base: process.env.PUBLIC_BASE_URL, allow: process.env.ALLOW_PRIVATE_ENDPOINTS };
const restore = (k: string, v: string | undefined) => (v === undefined ? delete process.env[k] : (process.env[k] = v));
afterEach(() => {
  restore("ENS_ENDPOINT_BASE", saved.ens);
  restore("PUBLIC_BASE_URL", saved.base);
  restore("ALLOW_PRIVATE_ENDPOINTS", saved.allow);
});

describe("a public URL in front of a local API", () => {
  beforeEach(() => {
    delete process.env.PUBLIC_BASE_URL;
    delete process.env.ALLOW_PRIVATE_ENDPOINTS;
    process.env.ENS_ENDPOINT_BASE = PUBLIC;
  });

  it("stops accepting private endpoints once the fleet's records point at a public URL", () => {
    delete process.env.ENS_ENDPOINT_BASE;
    expect(config.allowPrivateEndpoints).toBe(true);
    process.env.ENS_ENDPOINT_BASE = PUBLIC;
    expect(config.allowPrivateEndpoints).toBe(false);
    process.env.ENS_ENDPOINT_BASE = "http://localhost:4021";
    expect(config.allowPrivateEndpoints).toBe(true);
  });

  it("refuses a stranger's listing at a private address, but not our own sellers", async () => {
    expect(await endpointBlockedReason("http://127.0.0.1:3000/admin")).toMatch(/private address/);
    expect(await endpointBlockedReason("http://192.168.1.1/x")).toMatch(/private address/);
    expect(await endpointBlockedReason(`http://localhost:${config.port}/registry/cfo/tick`)).toMatch(/private address/);
    expect(await endpointBlockedReason(`http://localhost:${config.port}/sellers/fx-rates/rate`)).toBeNull();
    expect(await endpointBlockedReason(`${PUBLIC}/sellers/fx-rates/rate`)).toBeNull();
  });

  it("calls our own sellers over loopback even when they are listed under the tunnel", () => {
    expect(localEndpoint(`${PUBLIC}/sellers/travel-brief/brief?x=1`)).toBe(`http://127.0.0.1:${config.port}/sellers/travel-brief/brief?x=1`);
    expect(localEndpoint("https://other-team.example/sellers/x")).toBe("https://other-team.example/sellers/x");
  });

  it("dot segments cannot pass another path off as one of our sellers", () => {
    expect(isOwnSeller(`${PUBLIC}/sellers/../registry/cfo/tick`)).toBe(false);
    expect(isOwnSeller(`${PUBLIC}/sellers/fx-rates/rate`)).toBe(true);
  });
});

describe("the desk across its rename", () => {
  it("relabels the desk's events under any of its names, and leaves others alone", () => {
    const e = (agent: string) => ({ agent, ts: "t" });
    expect(asDesk([e("brief.autark.eth"), e(DESK_AGENT), e("fx.autark.eth")]).map((x) => x.agent)).toEqual([DESK_AGENT, DESK_AGENT, "fx.autark.eth"]);
    expect(asDesk([e(DESK_AGENT)], "brief.autark.eth")[0].agent).toBe("brief.autark.eth");
  });

  let onChain: Record<string, string>;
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
    problems: [],
  });
  beforeEach(() => {
    db.exec("DELETE FROM desk_events; DELETE FROM ens_status_writes;");
    sent = [];
    setStatusWriter(async (name, status) => {
      sent.push({ name, status });
      onChain[name] = status;
      return "0xfeed";
    });
  });
  afterEach(() => {
    setEnsReader(null);
    setStatusWriter(null);
  });
  const fleetOf = (names: string[]) => setEnsReader({ fleet: async () => names.map(agent), agent: async (n) => agent(n) });

  it("before ens:register moves it: the desk's status under its new name still pauses the old fleet name", async () => {
    onChain = { "brief.autark.eth": "active" };
    fleetOf(["brief.autark.eth"]);
    await publishStatus({ agent: DESK_AGENT, status: "paused", runwayHours: 0.5, balanceUnits: "0" });
    const run = await watchOnce();
    expect(sent).toEqual([{ name: "brief.autark.eth", status: "paused" }]);
    expect(run.skips).toEqual([]);
  });

  it("after: a pause it published under its old name still pauses the new name", async () => {
    onChain = { [DESK_AGENT]: "active" };
    fleetOf([DESK_AGENT]);
    await publishStatus({ agent: "brief.autark.eth", status: "insolvent", runwayHours: 0, balanceUnits: "0" });
    const run = await watchOnce();
    expect(sent).toEqual([{ name: DESK_AGENT, status: "insolvent" }]);
    expect(run.skips).toEqual([]);
  });
});
