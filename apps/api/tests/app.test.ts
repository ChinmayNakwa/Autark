import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { ASSET, ASSET_DECIMALS, ASSET_SYMBOL, config, EXPLORER_TX, NETWORK } from "../src/config.js";

afterEach(() => vi.unstubAllGlobals());

describe("createApp", () => {
  it("answers /healthz", async () => {
    const res = await createApp().request("/healthz");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it("describes the payment rail and merges module info on /api/info", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    const res = await createApp([() => ({ buyer: "0.0.1234" }), async () => ({ sellers: [] })]).request("/api/info");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({
      network: NETWORK,
      asset: { id: ASSET, symbol: ASSET_SYMBOL, decimals: ASSET_DECIMALS },
      explorerTx: EXPLORER_TX,
      facilitator: config.facilitatorUrl,
      llm: { available: false },
      buyer: "0.0.1234",
      sellers: [],
    });
  });

  it("sends the security headers", async () => {
    const res = await createApp().request("/healthz");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
  });
});
