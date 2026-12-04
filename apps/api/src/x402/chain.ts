import { config } from "../config.js";

/** @deprecated EVM public client — not used on the Hedera rail. */
export function chainClient(): never {
  throw new Error("chainClient (EVM) is not available on Hedera; use the mirror node");
}

export interface AuthRef {
  from: string;
  nonce: string;
  validBefore: number;
  signedAt: number;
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
 * Autark used EIP-3009 nonce; on Hedera `auth.nonce` is the replay key (tx id or payload hash).
 */
export async function lookupAuthorization(auth: AuthRef, now = Math.floor(Date.now() / 1000)): Promise<AuthLookup> {
  const key = auth.nonce;
  if (!key || key.startsWith("tx:") || key.startsWith("sig:")) {
    return { state: auth.validBefore <= now ? "unused" : "unknown", expired: auth.validBefore <= now };
  }
  try {
    const res = await fetch(`${config.hedera.mirrorUrl}/transactions/${encodeURIComponent(key)}`);
    if (res.status === 404) {
      return { state: auth.validBefore <= now ? "unused" : "unknown", expired: auth.validBefore <= now };
    }
    if (!res.ok) return { state: "unknown" };
    const body = (await res.json()) as {
      transactions?: { result?: string; transaction_id?: string; transfers?: { account?: string; amount?: number }[] }[];
    };
    const tx = body.transactions?.[0];
    if (!tx) return { state: "unknown" };
    if (tx.result === "SUCCESS") {
      const credit = tx.transfers?.find((t) => (t.amount ?? 0) > 0);
      return {
        state: "used",
        txHash: tx.transaction_id ?? key,
        amount: credit?.amount != null ? BigInt(credit.amount) : undefined,
        to: credit?.account,
      };
    }
    if (tx.result) return { state: "unused", expired: true, txHash: tx.transaction_id ?? key };
    return { state: "unknown" };
  } catch {
    return { state: "unknown" };
  }
}
