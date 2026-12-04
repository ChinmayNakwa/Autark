import { SpendCap, type CapReservation, type SpentSinceFn } from "@autark/core";
import { ASSET_DECIMALS, config } from "../config.js";
import { spentSince } from "../registry/store.js";

export { SpendCap, type CapReservation };

const spent: SpentSinceFn = (sinceIso, buyer) => spentSince(sinceIso, buyer);

/** The shared demo wallet counts only its own payments, so signed-in users' agent wallets never eat into its cap. */
export const spendCap = new SpendCap(config.spendCap.limit, config.spendCap.windowMs, spent, () => config.buyerAccountId || undefined, ASSET_DECIMALS);

export const capForWallet = (address: string) =>
  new SpendCap(config.spendCap.limit, config.spendCap.windowMs, spent, address.toLowerCase(), ASSET_DECIMALS);
