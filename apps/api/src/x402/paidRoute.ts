import type { Context } from "hono";
import {
  paidRoute as hederaPaidRoute,
  ServiceError,
  replayKey,
  type PaidRouteOptions,
  type ReplayGuard,
} from "@autark/rail-hedera";
import { ASSET, NETWORK, config } from "../config.js";
import { db } from "../db.js";
import { addSale } from "../registry/store.js";
import { getResourceServer } from "./resourceServer.js";

export { ServiceError, replayKey };
export type { PaidRouteOptions };

const claimNonce = db.prepare("INSERT INTO nonces (key, seller, status) VALUES (?, ?, 'pending') ON CONFLICT(key) DO NOTHING");
const releaseNonce = db.prepare("DELETE FROM nonces WHERE key = ? AND status = 'pending'");
const markSettled = db.prepare("UPDATE nonces SET status = 'settled', tx_hash = ? WHERE key = ?");

/**
 * Replay guard shared by every paid route and the paid MCP tools, kept in SQLite so it survives a restart.
 * In memory it would not: a payment replayed after a restart fails to settle as a duplicate, and the settle fallback
 * would then find the first settlement on the mirror node and serve the output again for free.
 */
export const replayGuard: ReplayGuard = {
  claim: (key, seller) => claimNonce.run(key, seller).changes > 0,
  release: (key) => void releaseNonce.run(key),
  settled: (key, tx) => void markSettled.run(tx, key),
};

/** Hedera paid route with legacy-compatible options + sales ledger hook. */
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
    resourceServer: (o) => getResourceServer(o),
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

/** What a paused seller answers to a paid request. The payment is never verified or settled. */
export const pausedRefusal = (c: Context) => c.json({ error: "this seller is paused by its owner; nothing was charged" }, 503);

/** @deprecated legacy name; Hedera uses replayKey. */
export const nonceKey = replayKey;
