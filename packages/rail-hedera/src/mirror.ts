/**
 * Mirror-node helpers shared by the seller (paidRoute's settle fallback) and the buyer's resolver.
 * Plain fetch + JSON only, so nothing from the Hedera SDK crosses the package boundary.
 */

const HBAR = new Set(["0.0.0", "HBAR"]);

/** SDK form `0.0.x@seconds.nanos` → mirror REST form `0.0.x-seconds-nanos`. Other strings pass through. */
export function mirrorTransactionId(id: string): string {
  const m = /^(\d+\.\d+\.\d+)@(\d+)\.(\d+)$/.exec(id);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : id;
}

interface MirrorTransfer {
  account?: string;
  amount?: number | string;
  token_id?: string;
}

export interface MirrorTransaction {
  result?: string;
  transaction_id?: string;
  /** "seconds.nanos" */
  consensus_timestamp?: string;
  transfers?: MirrorTransfer[];
  token_transfers?: MirrorTransfer[];
}

/** Net amount `account` received of `asset` in one mirror transaction record (0n if none). */
export function creditTo(tx: MirrorTransaction, account: string, asset: string): bigint {
  const rows = HBAR.has(asset) ? (tx.transfers ?? []) : (tx.token_transfers ?? []).filter((t) => t.token_id === asset);
  let net = 0n;
  for (const t of rows) {
    if (t.account !== account || t.amount === undefined) continue;
    try {
      net += BigInt(t.amount);
    } catch {
      /* skip malformed amount */
    }
  }
  return net;
}

export interface SettledTransfer {
  transaction: string;
  amount: bigint;
}

/**
 * The successful transaction with this id that paid `payTo` at least `minAmount` of `asset`, or null.
 * A SUCCESS result alone proves nothing: the payer controls the id and can land a different transaction under it.
 */
export async function findSettledTransfer(opts: {
  mirrorUrl: string;
  transactionId: string;
  payTo: string;
  asset: string;
  minAmount: bigint;
  /** Ignore a transfer that reached consensus before this (unix seconds): it belongs to an earlier request. */
  notBeforeS?: number;
  fetchFn?: typeof fetch;
}): Promise<SettledTransfer | null> {
  const base = opts.mirrorUrl.replace(/\/$/, "");
  const res = await (opts.fetchFn ?? fetch)(`${base}/transactions/${encodeURIComponent(mirrorTransactionId(opts.transactionId))}`);
  if (!res.ok) return null;
  const body = (await res.json()) as { transactions?: MirrorTransaction[] };
  for (const tx of body.transactions ?? []) {
    if (tx.result !== "SUCCESS") continue;
    if (opts.notBeforeS !== undefined && !(Number(tx.consensus_timestamp) >= opts.notBeforeS)) continue;
    const amount = creditTo(tx, opts.payTo, opts.asset);
    if (amount >= opts.minAmount && amount > 0n) return { transaction: tx.transaction_id ?? opts.transactionId, amount };
  }
  return null;
}
