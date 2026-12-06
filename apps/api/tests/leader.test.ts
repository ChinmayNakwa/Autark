import { describe, expect, it, vi } from "vitest";
import { acquireLease, leaseHolder, releaseLease, runAsLeader } from "../src/leader.js";

describe("leases", () => {
  it("lets one holder in at a time, and lets it renew", () => {
    expect(acquireLease("a", "p1", 1000, 100)).toBe(true);
    expect(acquireLease("a", "p2", 1050, 100)).toBe(false);
    expect(acquireLease("a", "p1", 1050, 100)).toBe(true); // renewed to 1150
    expect(acquireLease("a", "p2", 1120, 100)).toBe(false);
    expect(leaseHolder("a", 1120)).toBe("p1");
  });

  it("hands over once the holder stops renewing", () => {
    acquireLease("b", "p1", 1000, 100);
    expect(acquireLease("b", "p2", 1100, 100)).toBe(true);
    expect(leaseHolder("b", 1150)).toBe("p2");
  });

  it("hands over at once when the holder releases", () => {
    acquireLease("c", "p1", 1000, 100000);
    releaseLease("c", "p2"); // not the holder: no effect
    expect(acquireLease("c", "p2", 1001, 100)).toBe(false);
    releaseLease("c", "p1");
    expect(acquireLease("c", "p2", 1002, 100)).toBe(true);
  });

  it("runs the loops only while leading, and reports a lost lease", () => {
    vi.useFakeTimers();
    try {
      const onLead = vi.fn();
      const onLost = vi.fn();
      // Another process holds the lease for a long while: this one stands by.
      acquireLease("d", "other", Date.now(), 5000);
      const stop = runAsLeader("d", { onLead, onLost, ttlMs: 3000 });
      expect(onLead).not.toHaveBeenCalled();
      vi.advanceTimersByTime(6000); // the other lease expired; we take over
      expect(onLead).toHaveBeenCalledTimes(1);
      // somebody steals it after ours would have lapsed
      const t = Date.now();
      acquireLease("d", "thief", t + 10_000_000, 60_000);
      vi.setSystemTime(t + 10_000_001);
      vi.advanceTimersByTime(1000);
      expect(onLost).toHaveBeenCalledTimes(1);
      stop();
    } finally {
      vi.useRealTimers();
    }
  });
});
