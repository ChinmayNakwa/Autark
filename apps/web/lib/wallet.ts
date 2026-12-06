import { createPublicClient, createWalletClient, custom, type EIP1193Provider, erc20Abi } from "viem";
import { hedera, hederaTestnet } from "viem/chains";
import { isHedera, longZeroAddress, rail } from "./rail";

declare global {
  interface Window {
    ethereum?: EIP1193Provider;
  }
}

export const hasWallet = () => typeof window !== "undefined" && Boolean(window.ethereum);

/** Asks the browser wallet (MetaMask or similar) for an account and a signature on the server's sign-in message. */
export async function signInWithWallet(): Promise<string> {
  if (!window.ethereum) throw new Error("No browser wallet found. Install MetaMask and reload the page.");
  const wallet = createWalletClient({ transport: custom(window.ethereum) });
  const [account] = await wallet.requestAddresses();
  if (!account) throw new Error("The wallet did not share an account.");

  const q = new URLSearchParams({ address: account, uri: window.location.origin });
  const challengeRes = await fetch(`/auth/challenge?${q}`);
  const challenge = (await challengeRes.json().catch(() => null)) as { message?: string; error?: string } | null;
  if (!challengeRes.ok || !challenge?.message) throw new Error(challenge?.error || `could not start sign-in (${challengeRes.status})`);

  const signature = await wallet.signMessage({ account, message: challenge.message });
  const res = await fetch("/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message: challenge.message, signature }),
  });
  const data = (await res.json().catch(() => null)) as { address?: string; error?: string } | null;
  if (!res.ok || !data?.address) throw new Error(data?.error || `sign-in failed (${res.status})`);
  return data.address;
}

/** Asks the browser wallet to sign `message` with the signed-in address (an approval, not a sign-in). */
export async function signWithWallet(address: string, message: string): Promise<string> {
  if (!window.ethereum) throw new Error("No browser wallet found. Open the wallet you signed in with.");
  const wallet = createWalletClient({ transport: custom(window.ethereum) });
  const accounts = await wallet.requestAddresses();
  const account = accounts.find((a) => a.toLowerCase() === address.toLowerCase());
  if (!account) throw new Error(`Switch your wallet to ${address.slice(0, 6)}…${address.slice(-4)}, the address you signed in with.`);
  return wallet.signMessage({ account, message });
}

export async function signOut() {
  await fetch("/auth/logout", { method: "POST" });
}

/** Wallet popups report a refusal as an error with code 4001; that is not worth shouting about. */
export function walletErrorMessage(err: unknown): string | null {
  const e = err as { code?: number; message?: string; shortMessage?: string; cause?: { code?: number } };
  if (e?.code === 4001 || e?.cause?.code === 4001 || /user rejected|user denied/i.test(e?.message ?? "")) return null;
  return e?.shortMessage || e?.message || "sign-in failed";
}

/** The EVM chain the browser wallet uses for this rail (Hedera's JSON-RPC relay: testnet 296, mainnet 295). */
const walletChain = () => (rail().network === "hedera:mainnet" ? hedera : hederaTestnet);

/** An account or token as the wallet's EVM side sees it: 0x addresses pass through, Hedera ids become long-zero addresses. */
const evmAddress = (id: string): `0x${string}` => (id.startsWith("0x") ? (id as `0x${string}`) : longZeroAddress(id));

/**
 * Sends the payment asset from the user's own wallet to their agent account over Hedera's EVM relay: an HTS token
 * through its ERC-20 facade, HBAR (asset 0.0.0) as a plain value transfer. The user pays the gas in HBAR. The agent
 * account must already be associated with the token (the server does that when it creates the account).
 */
export async function fundAgentWallet(opts: { agent: string; asset: string; units: string; evmAgent?: string }, onSent?: (hash: string) => void): Promise<string> {
  if (!window.ethereum) throw new Error("No browser wallet found. Install MetaMask and reload the page.");
  if (!isHedera()) throw new Error(`funding from the browser is only wired for Hedera (this server pays on ${rail().network})`);
  const chain = walletChain();
  const wallet = createWalletClient({ chain, transport: custom(window.ethereum) });
  const [account] = await wallet.requestAddresses();
  if (!account) throw new Error("The wallet did not share an account.");
  try {
    await wallet.switchChain({ id: chain.id });
  } catch {
    // Unknown chain in this wallet (error 4902): add it, then switch.
    await wallet.addChain({ chain });
    await wallet.switchChain({ id: chain.id });
  }
  // Prefer the ECDSA alias (0x…). Long-zero encodings of 0.0.x make Hashio eth_estimateGas fail with INVALID_ALIAS_KEY
  // ("Network fee Unavailable" / "An internal error was received" in MetaMask).
  const rawTo = opts.evmAgent && opts.evmAgent.startsWith("0x") ? opts.evmAgent : opts.agent;
  if (rawTo.startsWith("0.0.")) {
    throw new Error("agent EVM address missing; reload the page and try funding again");
  }
  const to = evmAddress(rawTo);
  // HBAR on the EVM relay has 18 decimals (weibars); tinybars (8) are what the server counts.
  const hash =
    opts.asset === "0.0.0"
      ? await wallet.sendTransaction({ account, to, value: BigInt(opts.units) * 10n ** 10n, gas: 100_000n })
      : await wallet.writeContract({ account, address: evmAddress(opts.asset), abi: erc20Abi, functionName: "transfer", args: [to, BigInt(opts.units)], gas: 150_000n });
  onSent?.(hash);
  const publicClient = createPublicClient({ chain, transport: custom(window.ethereum) });
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error("The transfer failed on chain.");
  return hash;
}
