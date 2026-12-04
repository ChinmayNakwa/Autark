/** Stake contract parked — stub so credibility can load. */

export function slashedTotal(_payTo: string): { count: number; amount: bigint } {
  return { count: 0, amount: 0n };
}

export function claimSummary() {
  return { active: 0, executed: 0, vetoed: 0 };
}

export function listClaims(_q: { state?: string; seller?: string } = {}) {
  return [];
}

export function fileClaim(_args: unknown): void {
  /* no-op */
}

export function addSignature(_id: string, _body: unknown): never {
  throw new Error("staking is parked");
}

export function addRebuttal(_id: string, _body: unknown): never {
  throw new Error("staking is parked");
}
