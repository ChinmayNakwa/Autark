/** HBAR tinybars (1 HBAR = 10^8). */
export const HBAR_DECIMALS = 8;
export const HBAR_ASSET = "0.0.0";

/** Circle USDC on Hedera testnet (associate before receive). */
export const HEDERA_TESTNET_USDC = "0.0.429274";
export const USDC_DECIMALS = 6;

/** Per-call price ceiling used by the scheduler's "smallness" factor. Default = 0.1 HBAR. */
export const MAX_PRICE_UNITS = 10_000_000n;

export function toUnits(amount: number | string, decimals: number): bigint {
  const [whole, frac = ""] = String(amount).split(".");
  const pad = "0".repeat(decimals);
  return BigInt(whole || "0") * 10n ** BigInt(decimals) + BigInt((frac + pad).slice(0, decimals) || "0");
}

export function fromUnits(units: bigint | string | number, decimals: number): string {
  const u = BigInt(units);
  const base = 10n ** BigInt(decimals);
  const whole = u / base;
  const frac = (u % base).toString().padStart(decimals, "0");
  return `${whole}.${frac}`;
}

export function decimalsForAsset(asset: string): number {
  if (asset === HBAR_ASSET || asset === "HBAR") return HBAR_DECIMALS;
  if (asset === HEDERA_TESTNET_USDC) return USDC_DECIMALS;
  return HBAR_DECIMALS;
}
