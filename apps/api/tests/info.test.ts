import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("/api/info contributors", () => {
  it("reports the spend cap and no buyer when BUYER_PRIVATE_KEY is empty", async () => {
    const { buyerAddress, spendCapStatus } = await import("../src/info.js");
    expect(spendCapStatus()).toMatchObject({ enabled: true, limitDisplay: "0.500000" });
    expect(buyerAddress()).toBeNull();
  });

  it("has no buyer with a malformed BUYER_PRIVATE_KEY instead of throwing; the cap does not depend on the key", async () => {
    // On Hedera the shared cap is keyed by BUYER_ACCOUNT_ID, not by an address derived from the key.
    vi.stubEnv("BUYER_PRIVATE_KEY", "0xabc");
    vi.stubEnv("BUYER_ACCOUNT_ID", "0.0.2001");
    const { buyerAddress, spendCapStatus } = await import("../src/info.js");
    expect(spendCapStatus()).toMatchObject({ enabled: true, limitDisplay: "0.500000" });
    expect(buyerAddress()).toBeNull();
  });

  it("lists the active sellers with their public endpoints", async () => {
    const { infoContributors } = await import("../src/info.js");
    const { config } = await import("../src/config.js");
    const [, sellers] = infoContributors([
      { id: "fx-rates", path: "/rate", payTo: "0.0.1001" } as any,
      { id: "junk-fx", path: "/rate", payTo: "0.0.1002", adversarial: true } as any,
    ]);
    expect(await sellers()).toEqual({
      sellers: [
        { id: "fx-rates", payTo: "0.0.1001", endpoint: `${config.publicBaseUrl}/sellers/fx-rates/rate`, adversarial: false },
        { id: "junk-fx", payTo: "0.0.1002", endpoint: `${config.publicBaseUrl}/sellers/junk-fx/rate`, adversarial: true },
      ],
    });
  });
});
