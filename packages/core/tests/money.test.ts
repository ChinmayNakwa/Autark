import { describe, expect, it } from "vitest";
import { fromUnits, HBAR_DECIMALS, toUnits, USDC_DECIMALS } from "../src/money.js";

describe("money", () => {
  it("converts HBAR tinybars", () => {
    expect(toUnits("0.001", HBAR_DECIMALS)).toBe(100_000n);
    expect(fromUnits(100_000n, HBAR_DECIMALS)).toBe("0.00100000");
  });

  it("converts USDC base units", () => {
    expect(toUnits("0.05", USDC_DECIMALS)).toBe(50_000n);
    expect(fromUnits(50_000n, USDC_DECIMALS)).toBe("0.050000");
  });
});
