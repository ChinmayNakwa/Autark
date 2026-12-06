import { parsePrivateKey, transferFrom } from "../hedera/operator.js";

/**
 * A desk settles before it hires (see paidRoute's `settle: "before"`), so a job that fails after settling is paid back
 * from the desk's own account to the account that paid. Returns the refund's transaction id; throws if it did not land.
 */
export const deskRefund =
  (account: () => string, key: () => string) =>
  async (r: { payer: string; amount: bigint }): Promise<string> => {
    if (!/^0\.0\.\d+$/.test(r.payer) && !/^0x[0-9a-fA-F]{40}$/.test(r.payer)) throw new Error(`payer ${r.payer.slice(0, 40)} is not an account`);
    const out = await transferFrom({ from: account(), key: parsePrivateKey(key()), to: r.payer, amount: r.amount });
    if (out.outcome !== "settled") throw new Error(`refund ${out.outcome}: ${out.reason.slice(0, 160)}`);
    return out.transactionId;
  };
