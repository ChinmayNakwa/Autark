import type { InfoContributor } from "./app.js";
import { getPayer } from "./buyer/scout.js";
import { config } from "./config.js";
import type { activeSellerDefs } from "./sellers/index.js";
import { spendCap } from "./x402/spendCap.js";

type SellerDef = ReturnType<typeof activeSellerDefs>[number];

/**
 * The shared demo buyer's spend cap, or null when it cannot be read: a malformed BUYER_PRIVATE_KEY must not take
 * /api/info down with it.
 */
export function spendCapStatus() {
  try {
    return spendCap.status();
  } catch {
    return null;
  }
}

/** The shared demo buyer's address, or null when it is not configured. */
export function buyerAddress(): string | null {
  try {
    return getPayer().address;
  } catch {
    return null;
  }
}

/** /api/info fields from the buyer side and the built-in sellers. */
export function infoContributors(active: readonly SellerDef[]): InfoContributor[] {
  return [
    () => ({ buyer: buyerAddress(), spendCap: spendCapStatus() }),
    () => ({
      sellers: active.map((s) => ({ id: s.id, payTo: s.payTo, endpoint: `${config.publicBaseUrl}/sellers/${s.id}${s.path}`, adversarial: !!s.adversarial })),
    }),
  ];
}
