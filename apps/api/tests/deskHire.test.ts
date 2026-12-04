import { describe, expect, it } from "vitest";
import { DESK_ENS_SUPPLIERS, expectedCogs, suppliers } from "../src/sellers/brief.js";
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
