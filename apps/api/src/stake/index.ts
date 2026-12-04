/** Stake contract is parked for Hedera day-1 — stubs only so registry/credibility can boot. */

export interface StakePosition {
  staked: string;
  unlockAt: number | null;
  slashable: boolean;
  amount?: bigint;
  locked?: boolean;
}

export class StakeError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 403 | 404 | 409 | 429 | 503 = 400,
  ) {
    super(message);
  }
}

export const stakeEnabled = () => false;

export async function stakeOf(_seller: string, _fresh = false): Promise<StakePosition> {
  return { staked: "0", unlockAt: null, slashable: false, amount: 0n, locked: false };
}

export async function stakeInfo() {
  return { enabled: false, reason: "SellerStake is parked on Hedera; credibility stake checks return zero" };
}

export function listStakeEvents(_q: { seller?: string } = {}) {
  return [];
}
