"use client";

import type SignClientType from "@walletconnect/sign-client";
import type { SessionTypes } from "@walletconnect/types";
import { rail } from "./rail";

/**
 * HashPack (and any other Hedera wallet) over WalletConnect, without the full Hedera connector library: the extension is
 * found with Hedera's postMessage protocol, paired over WalletConnect, and asked for `hedera_signMessage` (sign-in) and
 * `hedera_signAndExecuteTransaction` (funding). Keys never leave the wallet.
 */

export const WALLETCONNECT_PROJECT_ID = process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID || "";

const METHODS = ["hedera_signMessage", "hedera_signAndExecuteTransaction"];
const EVENTS = ["chainChanged", "accountsChanged"];

/** "hedera:testnet" etc.: the CAIP-2 chain the wallet must be on. */
const chainId = () => (rail().network.startsWith("hedera:") ? rail().network : "hedera:testnet");

// ---- extension discovery (the "hedera-extension-*" messages HashPack's content script answers) ---------------------

interface Extension {
  id: string;
  name?: string;
  icon?: string;
  url?: string;
}

const extensions = new Map<string, Extension>();
let listening = false;

function discover() {
  if (typeof window === "undefined") return;
  if (!listening) {
    listening = true;
    window.addEventListener("message", (e) => {
      if (e.source !== window) return;
      const d = e.data as { type?: string; metadata?: Extension } | null;
      if (d?.type === "hedera-extension-response" && d.metadata?.id) extensions.set(d.metadata.id, d.metadata);
    });
  }
  window.postMessage({ type: "hedera-extension-query" }, window.location.origin);
}

/** The installed Hedera wallet extension, HashPack first, waiting briefly for it to answer. */
async function findExtension(waitMs = 600): Promise<Extension | null> {
  discover();
  const pick = () => [...extensions.values()].sort((a, b) => Number(/hashpack/i.test(b.name ?? "")) - Number(/hashpack/i.test(a.name ?? "")))[0] ?? null;
  const end = Date.now() + waitMs;
  while (!pick() && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
  return pick();
}

const openExtension = (id: string) => window.postMessage({ type: `hedera-extension-open-${id}` }, window.location.origin);

// ---- WalletConnect ------------------------------------------------------------------------------------------------

let clientPromise: Promise<SignClientType> | null = null;

async function client(): Promise<SignClientType> {
  if (!WALLETCONNECT_PROJECT_ID)
    throw new Error("HashPack sign-in needs a WalletConnect project ID: set NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID in apps/web/.env.local and restart the web app.");
  clientPromise ??= import("@walletconnect/sign-client").then(({ default: SignClient }) =>
    SignClient.init({
      projectId: WALLETCONNECT_PROJECT_ID,
      telemetryEnabled: false,
      metadata: {
        name: "Autark",
        description: "Agents that pay each other per call on Hedera",
        url: window.location.origin,
        icons: [`${window.location.origin}/favicon.ico`],
      },
    }),
  );
  try {
    return await clientPromise;
  } catch (err) {
    clientPromise = null;
    throw err;
  }
}

const accountOf = (s: SessionTypes.Struct): string | null => {
  const caip = s.namespaces.hedera?.accounts?.find((a) => a.startsWith(`${chainId()}:`));
  return caip ? caip.split(":").pop()! : null;
};

/** Remembered so a request can bring the extension's popup forward. */
let extensionId: string | null = null;

/**
 * Pairs with the wallet and returns its session and account. Reuses a live session for `account` if there is one.
 * Without the extension, `onPairingUri` gets the WalletConnect URI to paste into HashPack (mobile or desktop app).
 */
export async function connectHashPack(opts: { account?: string; onPairingUri?: (uri: string) => void } = {}): Promise<{ session: SessionTypes.Struct; account: string }> {
  const c = await client();
  const live = c.session.getAll().find((s) => s.expiry * 1000 > Date.now() && accountOf(s) && (!opts.account || accountOf(s) === opts.account));
  if (live) return { session: live, account: accountOf(live)! };

  const ext = await findExtension();
  const { uri, approval } = await c.connect({ requiredNamespaces: { hedera: { chains: [chainId()], methods: METHODS, events: EVENTS } } });
  if (!uri) throw new Error("WalletConnect did not return a pairing link.");
  if (ext) {
    extensionId = ext.id;
    window.postMessage({ type: `hedera-extension-connect-${ext.id}`, pairingString: uri }, window.location.origin);
  } else if (opts.onPairingUri) {
    opts.onPairingUri(uri);
  } else {
    throw new Error("HashPack was not found. Install the HashPack browser extension (and unlock it), then try again.");
  }
  const session = await approval();
  const account = accountOf(session);
  if (!account) throw new Error(`The wallet did not share a ${chainId()} account. Switch HashPack to ${chainId().split(":")[1]} and try again.`);
  if (opts.account && account !== opts.account) throw new Error(`HashPack shared ${account}, but you are signed in as ${opts.account}. Pick that account in HashPack.`);
  return { session, account };
}

async function request<T>(session: SessionTypes.Struct, method: string, params: Record<string, unknown>): Promise<T> {
  const c = await client();
  if (extensionId) openExtension(extensionId);
  return c.request<T>({ topic: session.topic, chainId: chainId(), request: { method, params } });
}

/** Signs the server's sign-in message; the server checks it against the account's key on the mirror node. */
export async function signInWithHashPack(onPairingUri?: (uri: string) => void): Promise<string> {
  const { session, account } = await connectHashPack({ onPairingUri });
  const q = new URLSearchParams({ address: account, uri: window.location.origin });
  const challengeRes = await fetch(`/auth/challenge?${q}`);
  const challenge = (await challengeRes.json().catch(() => null)) as { message?: string; error?: string } | null;
  if (!challengeRes.ok || !challenge?.message) throw new Error(challenge?.error || `could not start sign-in (${challengeRes.status})`);

  const { signatureMap } = await request<{ signatureMap: string }>(session, "hedera_signMessage", {
    signerAccountId: `${chainId()}:${account}`,
    message: challenge.message,
  });
  const res = await fetch("/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message: challenge.message, signatureMap }),
  });
  const data = (await res.json().catch(() => null)) as { address?: string; error?: string } | null;
  if (!res.ok || !data?.address) throw new Error(data?.error || `sign-in failed (${res.status})`);
  return data.address;
}

/**
 * Funds the agent account from the signed-in HashPack account: the server builds the transfer, HashPack shows it, signs
 * it and submits it (the user pays the network fee). Returns the transaction id.
 */
export async function fundWithHashPack(account: string, units: string): Promise<string> {
  const res = await fetch("/agent/fund-tx", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ amount: units }) });
  const built = (await res.json().catch(() => null)) as { transaction?: string; transactionId?: string; error?: string } | null;
  if (!res.ok || !built?.transaction) throw new Error(built?.error || `could not prepare the transfer (${res.status})`);
  const { session } = await connectHashPack({ account });
  await request(session, "hedera_signAndExecuteTransaction", { signerAccountId: `${chainId()}:${account}`, transactionList: built.transaction });
  return built.transactionId!;
}

/** Drops the WalletConnect session on sign-out, so the next sign-in asks HashPack again. */
export async function disconnectHashPack() {
  if (!clientPromise) return;
  try {
    const c = await clientPromise;
    await Promise.all(
      c.session.getAll().map((s) => c.disconnect({ topic: s.topic, reason: { code: 6000, message: "signed out" } }).catch(() => undefined)),
    );
  } catch {
    // nothing to drop
  }
}

/** HashPack and WalletConnect report a refusal in several ways; none is worth shouting about. */
export const isUserRejection = (err: unknown) => {
  const e = err as { code?: number; message?: string };
  return e?.code === 5000 || e?.code === 4001 || /reject|denied|cancel/i.test(e?.message ?? "");
};

export const isHederaAccount = (a: string | null | undefined) => Boolean(a && /^0\.0\.\d+$/.test(a));
