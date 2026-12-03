import { describe, expect, it } from "vitest";
import { fromUnits, MAX_PRICE_UNITS, toUnits } from "../src/config.js";

describe("money units", () => {
  it("converts exactly with the asset's decimals (6 in tests)", () => {
    expect(toUnits("0.005")).toBe(5000n);
    expect(toUnits("1")).toBe(1_000_000n);
    expect(toUnits("0.1234567")).toBe(123_456n);
    expect(fromUnits(5000n)).toBe("0.005000");
    expect(fromUnits("1234567")).toBe("1.234567");
  });

  it("works for 8-decimal assets like HBAR", () => {
    expect(toUnits("0.001", 8)).toBe(100_000n);
    expect(fromUnits(100_000n, 8)).toBe("0.00100000");
  });

  it("caps a paid call at MAX_PRICE (0.10 by default)", () => {
    expect(MAX_PRICE_UNITS).toBe(100_000n);
  });
});
