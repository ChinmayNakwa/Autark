import { ASSET_SYMBOL, fromUnits } from "../config.js";

/** An amount for people: at most 4 decimals, trailing zeros dropped, with the asset's symbol ("2 HBAR", "3.2884 HBAR"). */
export function amount(units: bigint | string): string {
  const [whole, frac = ""] = fromUnits(units).split(".");
  const cut = frac.slice(0, 4).replace(/0+$/, "");
  return `${whole}${cut ? `.${cut}` : ""} ${ASSET_SYMBOL}`;
}
