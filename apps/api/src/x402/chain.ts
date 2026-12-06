import { creditTo, mirrorTransactionId, type MirrorTransaction } from "@autark/rail-hedera";
import { ASSET, config } from "../config.js";

/** @deprecated EVM public client — not used on the Hedera rail. */
export function chainClient(): never {
  throw new Error("chainClient (EVM) is not available on Hedera; use the mirror node");
}

export interface AuthRef {
  from: string;
  nonce: string;
  validBefore: number;
  signedAt: number;
  /** Who the payment was for; lets the lookup read the amount paid to them instead of guessing. */
  payTo?: string;
}

export type LookupState = "used" | "unused" | "unknown";

export interface AuthLookup {
  state: LookupState;
  expired?: boolean;
  txHash?: string;
  amount?: bigint;
  to?: string;
}

/** Mirror-node time roughly equals wall clock on Hedera. */
export async function chainTime(): Promise<number> {
  return Math.floor(Date.now() / 1000);
}

/**
 * Resolve a signed payment by its replay key / Hedera transaction id.
 * Previously used EIP-3009 nonce; on Hedera `auth.nonce` is the replay key (tx id or payload hash).
 */
export async function lookupAuthorization(auth: AuthRef, now = Math.floor(Date.now() / 1000)): Promise<AuthLookup> {
  const key = auth.nonce;
  // A hash of bytes we could not decode names no transaction the mirror node can find, so it can never prove the
  // payment did not land. The buyer keeps such an amount spent; the ledger keeps the row open instead of guessing.
  if (!key || key.startsWith("tx:") || key.startsWith("sig:")) return { state: "unknown" };
  try {
    const res = await fetch(`${config.hedera.mirrorUrl}/transactions/${encodeURIComponent(mirrorTransactionId(key))}`);
    if (res.status === 404) {
      return { state: auth.validBefore <= now ? "unused" : "unknown", expired: auth.validBefore <= now };
    }
    if (!res.ok) return { state: "unknown" };
    const body = (await res.json()) as { transactions?: MirrorTransaction[] };
    const txs = body.transactions ?? [];
    const ok = txs.find((t) => t.result === "SUCCESS");
    if (ok) {
      // Only the credit to the seller is the payment; the record also lists node and network fee transfers.
      const paid = auth.payTo ? creditTo(ok, auth.payTo, ASSET) : 0n;
      return {
        state: "used",
        txHash: ok.transaction_id ?? key,
        amount: paid > 0n ? paid : undefined,
        to: auth.payTo,
      };
    }
    const tx = txs[0];
    if (!tx) return { state: "unknown" };
    if (tx.result) return { state: "unused", expired: true, txHash: tx.transaction_id ?? key };
    return { state: "unknown" };
  } catch {
    return { state: "unknown" };
  }
}
