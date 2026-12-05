import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { listDeskEvents } from "../src/desk/hcs.js";
import { getDeskState, setDeskState } from "../src/desk/solvency.js";
import { DESK_ENS_SUPPLIERS, expectedCogs, suppliers, travelBrief } from "../src/sellers/brief.js";
import type { ServiceWithReputation } from "../src/registry/store.js";
import { cityInput, cityOutput } from "../src/sellers/city.js";
import { fxInput, fxOutput, summariseInput, summariseOutput } from "../src/sellers/schemas.js";

function svc(partial: Partial<ServiceWithReputation> & { id: string; price: string }): ServiceWithReputation {
  return {
    name: partial.id,
    category: "data",
    endpoint: "http://localhost/x",
    method: "POST",
    network: "hedera:testnet",
    asset: "0.0.0",
    payTo: "0.0.1",
    inputSchema: {},
    outputSchema: {},
    description: "",
    owner: "t",
    verification: "verified",
    verificationNote: "",
    verifiedAt: null,
    reputation: { attempts: 1, successes: 1, successRate: 1, medianLatencyMs: 10, score: 1, isNew: false },
    ...partial,
  } as ServiceWithReputation;
}

describe("desk ENS hire preference", () => {
  it("prefers city.autark.eth over another verified weather seller", () => {
    const all = [
      svc({
        id: "other-weather",
        category: "data",
        price: "1500",
        inputSchema: cityInput,
        outputSchema: cityOutput,
      }),
      svc({
        id: "city-info",
        category: "data",
        price: "2000",
        inputSchema: cityInput,
        outputSchema: cityOutput,
        ens: { name: DESK_ENS_SUPPLIERS.weather, problems: [] },
      }),
    ];
    const ranked = suppliers(all, "weather");
    expect(ranked[0]?.id).toBe("city-info");
    expect(expectedCogs(all, false)).toBeNull(); // no fx yet
  });

  it("sums ENS-preferred prices for expected COGS", () => {
    const all = [
      svc({
        id: "city-info",
        category: "data",
        price: "2000",
        inputSchema: cityInput,
        outputSchema: cityOutput,
        ens: { name: "city.autark.eth", problems: [] },
      }),
      svc({
        id: "fx-rates",
        category: "data",
        price: "1000",
        inputSchema: fxInput,
        outputSchema: fxOutput,
        ens: { name: "fx.autark.eth", problems: [] },
      }),
      svc({
        id: "hindi-summary",
        category: "inference",
        price: "10000",
        inputSchema: summariseInput,
        outputSchema: summariseOutput,
        ens: { name: "hindi.autark.eth", problems: [] },
      }),
    ];
    expect(expectedCogs(all, false)).toBe(3000n);
    expect(expectedCogs(all, true)).toBe(13000n);
  });
});

describe("desk refusals and its published status", () => {
  const deps = (held: bigint) => ({
    pay: (async () => {
      throw new Error("must not pay");
    }) as never,
    address: "0.0.1",
    balance: async () => held,
    services: () => [] as ServiceWithReputation[],
  });
  const statusEvents = () => listDeskEvents(500).filter((e) => e.kind === "status").length;

  beforeEach(() => setDeskState({ status: "active", priceBps: 100, note: "test reset" }));
  afterEach(() => setDeskState({ status: "active", priceBps: 100, note: "test reset" }));

  it("an active desk turning down one job (no verified suppliers) publishes no status, so its ENS name stays active", async () => {
    const before = statusEvents();
    await expect(travelBrief({ city: "Tokyo", amount: 100, from: "GBP" }, deps(1_000_000_000n))).rejects.toThrow(/no verified suppliers/);
    expect(statusEvents()).toBe(before);
    expect(getDeskState().status).toBe("active");
  });

  it("a paused desk still publishes its pause", async () => {
    setDeskState({ status: "paused", note: "operator" });
    const before = statusEvents();
    await expect(travelBrief({ city: "Tokyo", amount: 100, from: "GBP" }, deps(1_000_000_000n))).rejects.toThrow(/desk is paused/);
    const [last] = listDeskEvents(1);
    expect(statusEvents()).toBe(before + 1);
    expect((last!.payload as { status?: string }).status).toBe("paused");
  });
});
