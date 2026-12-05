import {
  AccountCreateTransaction,
  AccountId,
  Client,
  Hbar,
  PrecheckStatusError,
  PrivateKey,
  ReceiptStatusError,
  TokenAssociateTransaction,
  TransactionId,
  TransferTransaction,
} from "@hiero-ledger/sdk";
import { ASSET, config } from "../config.js";

/**
 * The server's own Hedera operator account (HEDERA_OPERATOR_ID / HEDERA_OPERATOR_KEY). It creates each signed-in user's
 * agent account and pays the network fee of their withdrawals, so an agent account never needs HBAR set aside for fees.
 */

export const operatorConfigured = () => Boolean(config.hedera.operatorId && config.hedera.operatorKey);

/** Portal keys are usually ECDSA hex; DER strings (ED25519 or ECDSA) are parsed by their own header. */
export function parsePrivateKey(raw: string): PrivateKey {
  const hex = raw.replace(/^0x/, "");
  return /^[0-9a-fA-F]{64}$/.test(hex) ? PrivateKey.fromStringECDSA(hex) : PrivateKey.fromString(raw);
}

let client: Client | null = null;

function operatorClient(): Client {
  if (client) return client;
  if (!operatorConfigured()) throw new Error("this server has no HEDERA_OPERATOR_ID / HEDERA_OPERATOR_KEY");
  const c = Client.forName(config.hedera.network);
  c.setOperator(AccountId.fromString(config.hedera.operatorId), parsePrivateKey(config.hedera.operatorKey));
  client = c;
  return c;
}

/** The account id behind an EVM alias (0x...), from the mirror node; null if there is none. */
export async function accountByAlias(evmAddress: string, fetchFn: typeof fetch = fetch): Promise<string | null> {
  const res = await fetchFn(`${config.hedera.mirrorUrl}/accounts/${evmAddress.toLowerCase()}?transactions=false`, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) return null;
  const body = (await res.json()) as { account?: string; deleted?: boolean };
  return body.account && !body.deleted ? body.account : null;
}

/**
 * Creates an account controlled by `key` (ECDSA), with its EVM address as the alias, paid for by the operator.
 * Hedera refuses a second account for the same alias, so if an earlier attempt landed (or the answer was lost) the
 * existing account is found by its alias instead of creating another one.
 */
export async function createAccountFor(key: PrivateKey): Promise<string> {
  const evm = `0x${key.publicKey.toEvmAddress()}`;
  try {
    const res = await new AccountCreateTransaction()
      .setECDSAKeyWithAlias(key.publicKey)
      .setInitialBalance(new Hbar(0))
      .setAccountMemo("autark agent account")
      .execute(operatorClient());
    const receipt = await res.getReceipt(operatorClient());
    if (receipt.accountId) return receipt.accountId.toString();
  } catch (err) {
    const existing = await accountByAlias(evm).catch(() => null);
    if (existing) return existing;
    throw err;
  }
  const existing = await accountByAlias(evm);
  if (existing) return existing;
  throw new Error("the account was created but its id could not be read; try again in a minute");
}

export type TransferOutcome =
  | { outcome: "settled"; transactionId: string }
  | { outcome: "failed"; transactionId: string | null; reason: string }
  | { outcome: "unknown"; transactionId: string; reason: string };

/**
 * Lets an account hold a token. Agent accounts are created without free associations, so their first buy of a token
 * needs this; the account itself pays the network fee.
 */
export async function ensureTokenAssociated(accountId: string, key: PrivateKey, tokenId: string): Promise<string | null> {
  const get = async (path: string) => {
    const res = await fetch(`${config.hedera.mirrorUrl}/accounts/${accountId}${path}`, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`mirror node answered ${res.status}`);
    return (await res.json()) as any;
  };
  const [account, tokens] = await Promise.all([get("?transactions=false"), get(`/tokens?token.id=${tokenId}`)]);
  if (tokens?.tokens?.length || account?.max_automatic_token_associations === -1) return null;
  const c = Client.forName(config.hedera.network);
  c.setOperator(AccountId.fromString(accountId), key);
  try {
    const res = await new TokenAssociateTransaction().setAccountId(accountId).setTokenIds([tokenId]).execute(c);
    await res.getReceipt(c);
    return res.transactionId.toString();
  } catch (err: any) {
    if (String(err?.message ?? err).includes("TOKEN_ALREADY_ASSOCIATED")) return null;
    throw err;
  } finally {
    c.close();
  }
}

/**
 * Moves `amount` base units of the payment asset from an account the server holds the key of to `to` (a 0.0.x id or
 * an 0x EVM address, which Hedera turns into an account on first use). The operator pays the fee, so "all" of an HBAR
 * balance can leave. Says "unknown" only when the transaction reached the network and its outcome was not read.
 */
export async function transferFrom(opts: { from: string; key: PrivateKey; to: string; amount: bigint; asset?: string }): Promise<TransferOutcome> {
  const asset = opts.asset ?? ASSET;
  const c = operatorClient();
  const from = AccountId.fromString(opts.from);
  const to = /^0x[0-9a-fA-F]{40}$/.test(opts.to) ? AccountId.fromEvmAddress(0, 0, opts.to) : AccountId.fromString(opts.to);
  const txId = TransactionId.generate(c.operatorAccountId!);
  const id = txId.toString();
  let tx = new TransferTransaction().setTransactionId(txId).setTransactionMemo("autark agent withdraw");
  if (asset === "0.0.0") {
    tx = tx.addHbarTransfer(from, Hbar.fromTinybars((-opts.amount).toString())).addHbarTransfer(to, Hbar.fromTinybars(opts.amount.toString()));
  } else {
    if (opts.amount > BigInt(Number.MAX_SAFE_INTEGER)) return { outcome: "failed", transactionId: null, reason: "amount too large for one transfer" };
    tx = tx.addTokenTransfer(asset, from, -Number(opts.amount)).addTokenTransfer(asset, to, Number(opts.amount));
  }
  let signed: TransferTransaction;
  try {
    signed = await tx.freezeWith(c).sign(opts.key);
  } catch (err: any) {
    return { outcome: "failed", transactionId: null, reason: `could not build the transfer: ${String(err?.message ?? err).slice(0, 200)}` };
  }
  let response;
  try {
    response = await signed.execute(c);
  } catch (err: any) {
    // Refused at precheck: the network never took it, so nothing can move.
    if (err instanceof PrecheckStatusError) return { outcome: "failed", transactionId: id, reason: `refused by the network: ${err.status.toString()}` };
    return { outcome: "unknown", transactionId: id, reason: String(err?.message ?? err).slice(0, 300) };
  }
  try {
    await response.getReceipt(c);
    return { outcome: "settled", transactionId: id };
  } catch (err: any) {
    if (err instanceof ReceiptStatusError) return { outcome: "failed", transactionId: id, reason: `the transfer failed: ${err.status.toString()}` };
    return { outcome: "unknown", transactionId: id, reason: String(err?.message ?? err).slice(0, 300) };
  }
}

/**
 * An unsigned, frozen transfer of `amount` from the user's own account to their agent account, for their wallet to
 * sign and submit (HashPack's hedera_signAndExecuteTransaction). The user pays the fee; no operator key is used.
 * Returns the transaction as base64 bytes, the form Hedera WalletConnect wallets take.
 */
export function fundingTransaction(opts: { from: string; to: string; amount: bigint; asset?: string }): { transaction: string; transactionId: string } {
  const asset = opts.asset ?? ASSET;
  const c = Client.forName(config.hedera.network);
  const from = AccountId.fromString(opts.from);
  const to = AccountId.fromString(opts.to);
  const txId = TransactionId.generate(from);
  let tx = new TransferTransaction().setTransactionId(txId).setTransactionMemo("autark agent funding");
  if (asset === "0.0.0") {
    tx = tx.addHbarTransfer(from, Hbar.fromTinybars((-opts.amount).toString())).addHbarTransfer(to, Hbar.fromTinybars(opts.amount.toString()));
  } else {
    if (opts.amount > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("amount too large for one transfer");
    tx = tx.addTokenTransfer(asset, from, -Number(opts.amount)).addTokenTransfer(asset, to, Number(opts.amount));
  }
  const frozen = tx.freezeWith(c);
  c.close();
  return { transaction: Buffer.from(frozen.toBytes()).toString("base64"), transactionId: txId.toString() };
}
