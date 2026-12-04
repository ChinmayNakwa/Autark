import {
  paidRoute as hederaPaidRoute,
  ServiceError,
  memoryReplayGuard,
  replayKey,
  type PaidRouteOptions,
  type ReplayGuard,
} from "@autark/rail-hedera";
import { ASSET, NETWORK, config } from "../config.js";
import { addSale } from "../registry/store.js";

export { ServiceError, replayKey };
export type { PaidRouteOptions };

const guard = memoryReplayGuard();

export const replayGuard: ReplayGuard = {
  claim: (key, seller) => guard.claim(key, seller),
  release: (key) => guard.release(key),
  settled: (key, tx) => guard.settled(key, tx),
};

/** Hedera paid route with Autark-compatible options + sales ledger hook. */
export function paidRoute<I = unknown, O = unknown>(
  opts: Omit<PaidRouteOptions<I, O>, "network" | "asset" | "publicBaseUrl" | "replay" | "onSale"> & {
    network?: string;
    asset?: string;
    onSale?: PaidRouteOptions<I, O>["onSale"];
  },
) {
  return hederaPaidRoute<I, O>({
    ...opts,
    network: opts.network ?? NETWORK,
    asset: opts.asset ?? ASSET,
    publicBaseUrl: config.publicBaseUrl,
    replay: replayGuard,
    onSale: (sale) => {
      opts.onSale?.(sale);
      addSale({
        seller: sale.seller,
        payer: sale.payer,
        amount: sale.amount,
        txHash: sale.txHash,
        status: sale.status,
        reason: sale.reason,
        latencyMs: sale.latencyMs,
      });
    },
  });
}

/** @deprecated Autark name; Hedera uses replayKey. */
export const nonceKey = replayKey;
