import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DESK_BASE_PRICE,
  DESK_TYPICAL_COGS,
  evaluateSolvency,
  getDeskState,
  refreshAfterJob,
  runwayHours,
  setDeskState,
} from "../src/desk/solvency.js";

describe("desk solvency", () => {
  beforeEach(() => {
    setDeskState({ status: "active", priceBps: 100, note: "test reset" });
  });

  afterEach(() => {
    setDeskState({ status: "active", priceBps: 100, note: "test reset" });
  });

  it("runwayHours is jobs of float at 1 job/hour", () => {
    expect(runwayHours(30_000n, 3_000n)).toBe(10);
    expect(runwayHours(2_000n, 3_000n)).toBe(0);
  });

  it("refuses when expected COGS ≥ price", () => {
    const d = evaluateSolvency({
      balance: 1_000_000n,
      expectedCost: DESK_BASE_PRICE,
      typicalCost: DESK_TYPICAL_COGS,
    });
    expect(d.ok).toBe(false);
    expect(d.reason).toMatch(/unprofitable|≥ price/i);
  });

  it("accepts a profitable job with enough float", () => {
    const d = evaluateSolvency({
      balance: 100_000n,
      expectedCost: 3_000n,
      typicalCost: 3_000n,
    });
    expect(d.ok).toBe(true);
    expect(d.price).toBe(DESK_BASE_PRICE);
    expect(d.marginUnits).toBe(DESK_BASE_PRICE - 3_000n);
  });

  it("pauses when runway < 1h and apply=true", () => {
    const d = evaluateSolvency({
      balance: 2_000n, // < one typical job
      expectedCost: 3_000n,
      typicalCost: 3_000n,
      apply: true,
    });
    expect(d.ok).toBe(false);
    expect(d.status).toBe("paused");
    expect(getDeskState().status).toBe("paused");
  });

  it("reprices +20% when runway < 6h", () => {
    // 5 jobs left → 5h runway
    const d = evaluateSolvency({
      balance: 15_000n,
      expectedCost: 3_000n,
      typicalCost: 3_000n,
      apply: true,
    });
    expect(d.ok).toBe(true);
    expect(d.price).toBe((DESK_BASE_PRICE * 120n) / 100n);
    expect(getDeskState().priceBps).toBe(120);
  });

  it("refreshAfterJob marks insolvent when balance < typical", () => {
    const s = refreshAfterJob(1_000n, 3_000n);
    expect(s.status).toBe("insolvent");
  });

  it("honours an already-paused desk", () => {
    setDeskState({ status: "paused", note: "manual" });
    const d = evaluateSolvency({
      balance: 1_000_000n,
      expectedCost: 3_000n,
      typicalCost: 3_000n,
    });
    expect(d.ok).toBe(false);
    expect(d.reason).toMatch(/paused/);
  });
});
