import { describe, expect, it } from "vitest";
import { SpendCap } from "../src/spendCap.js";

const HOUR = 60 * 60_000;

describe("wallet-level spend cap", () => {
  it("50 parallel reservations cannot push past the limit", async () => {
    const cap = new SpendCap(10_000n, HOUR);
    const holds = (await Promise.all(Array.from({ length: 50 }, () => cap.reserve(1_000n)))).filter(Boolean);
    expect(holds).toHaveLength(10);
    expect(await cap.reserve(1n)).toBeNull();
    holds[0]!.release();
    expect(await cap.reserve(1_000n)).not.toBeNull();
  });

  it("limit 0 disables the cap", async () => {
    const cap = new SpendCap(0n, HOUR);
    expect(cap.enabled).toBe(false);
    expect(await cap.reserve(10n ** 12n)).not.toBeNull();
  });

  it("counts injected spentSince plus in-flight", async () => {
    const cap = new SpendCap(10_000n, HOUR, () => 6_000n);
    expect(cap.used()).toBe(6_000n);
    const hold = await cap.reserve(3_000n);
    expect(hold).not.toBeNull();
    expect(cap.used()).toBe(9_000n);
    expect(await cap.reserve(2_000n)).toBeNull();
    hold!.release();
    expect(await cap.reserve(4_000n)).not.toBeNull();
  });
});
