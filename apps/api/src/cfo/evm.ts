import { createPublicClient, createWalletClient, http, type Address, type Hex, type PublicClient, type WalletClient } from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { hederaTestnet } from "viem/chains";
import { config } from "../config.js";
import { currentCtx, signingCtx } from "./ctx.js";

/**
 * EVM access to Hedera (testnet) through the JSON-RPC relay, for the CFO's DeFi venues (Bonzo, SaucerSwap).
 *
 * Two unit rules of the relay that every caller here depends on:
 * - `value` on a transaction is in weibars (1 tinybar = 10^10 wei), so 1 HBAR is 10^18, as on Ethereum.
 * - Inside a contract HBAR is in tinybars (8 decimals), and HTS tokens keep their own decimals.
 */

export const WEI_PER_TINYBAR = 10_000_000_000n;
export const tinybarsToWei = (tinybars: bigint) => tinybars * WEI_PER_TINYBAR;

/** The long-zero EVM address of a 0.0.x entity id (tokens and contracts are called at this address). */
export function longZero(id: string): Address {
  const num = Number(id.split(".")[2]);
  if (!Number.isInteger(num) || num < 0) throw new Error(`not a Hedera entity id: ${id}`);
  return `0x${num.toString(16).padStart(40, "0")}` as Address;
}

let pub: PublicClient | null = null;
export function publicClient(): PublicClient {
  pub ??= createPublicClient({ chain: hederaTestnet, transport: http(config.hedera.jsonRpcUrl, { timeout: 30_000 }) }) as PublicClient;
  return pub;
}

/** The current CFO's key (Autark's CFO_PRIVATE_KEY, or a user's agent wallet key), ECDSA hex. Never logged; only its address leaves this module. */
export function cfoAccount(): PrivateKeyAccount {
  const raw = currentCtx().privateKey;
  if (!raw || raw === "0x") throw new Error("this server has no CFO_PRIVATE_KEY");
  return privateKeyToAccount(raw as Hex);
}

const wallets = new Map<string, WalletClient>();
/** The CFO's signing wallet. Only inside a context set on purpose (see signingCtx), never by falling back to Autark's. */
export function cfoWallet(): WalletClient {
  const ctx = signingCtx();
  const key = ctx.firm;
  let w = wallets.get(key);
  if (!w) {
    if (!ctx.privateKey || ctx.privateKey === "0x") throw new Error("this server has no CFO_PRIVATE_KEY");
    w = createWalletClient({ account: privateKeyToAccount(ctx.privateKey as Hex), chain: hederaTestnet, transport: http(config.hedera.jsonRpcUrl, { timeout: 60_000 }) });
    wallets.set(key, w);
  }
  return w;
}

/** Who signs and pays for a contract call: the CFO, or a user's agent wallet. */
export interface Signer {
  account: PrivateKeyAccount;
  wallet: WalletClient;
}
export const cfoSigner = (): Signer => {
  const wallet = cfoWallet();
  return { account: wallet.account as PrivateKeyAccount, wallet };
};
export function signerFor(privateKey: Hex): Signer {
  const account = privateKeyToAccount(privateKey);
  return { account, wallet: createWalletClient({ account, chain: hederaTestnet, transport: http(config.hedera.jsonRpcUrl, { timeout: 60_000 }) }) };
}

/** A HashScan link for an EVM transaction hash. */
export const hashscanTx = (hash: string) => `https://hashscan.io/${config.hedera.network}/transaction/${hash}`;
