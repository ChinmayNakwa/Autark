import { Mutex } from "async-mutex";
import { fromUnits } from "./money.js";

export interface CapReservation {
  release(): void;
}

export type SpentSinceFn = (sinceIso: string, buyer?: string) => bigint;

/**
 * Wallet-wide spend cap across runs. Counts ledger spending in the rolling window plus in-flight holds.
 * `spentSince` is injected so this module stays free of DB imports.
 *
 * port(spendCap): from Autark @ b2381c3 — src/x402/spendCap.ts (validBefore → Hedera validity window handled by spentSince)
 */
export class SpendCap {
  private inFlight = 0n;
  private mutex = new Mutex();

  constructor(
    readonly limit: bigint,
    readonly windowMs: number,
    private readonly spentSince: SpentSinceFn = () => 0n,
    private readonly buyer?: string | (() => string | undefined),
    private readonly displayDecimals = 8,
  ) {}

  get enabled() {
    return this.limit > 0n && this.windowMs > 0;
  }

  used(now = Date.now()): bigint {
    const buyer = typeof this.buyer === "function" ? this.buyer() : this.buyer;
    return this.spentSince(new Date(now - this.windowMs).toISOString(), buyer) + this.inFlight;
  }

  status(now = Date.now()) {
    const used = this.used(now);
    const remaining = this.limit > used ? this.limit - used : 0n;
    return {
      enabled: this.enabled,
      limit: this.limit.toString(),
      limitDisplay: fromUnits(this.limit, this.displayDecimals),
      windowMinutes: Math.round(this.windowMs / 60_000),
      used: used.toString(),
      usedDisplay: fromUnits(used, this.displayDecimals),
      remaining: remaining.toString(),
      remainingDisplay: fromUnits(remaining, this.displayDecimals),
    };
  }

  /** Hold `amount` until release(). Release only after the ledger row for the payment has been written. */
  reserve(amount: bigint, now = Date.now()): Promise<CapReservation | null> {
    return this.mutex.runExclusive(() => {
      if (this.enabled && this.used(now) + amount > this.limit) return null;
      this.inFlight += amount;
      let done = false;
      return {
        release: () => {
          if (done) return;
          done = true;
          this.inFlight -= amount;
        },
      };
    });
  }
}
