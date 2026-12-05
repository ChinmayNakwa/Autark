"use client";

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import useSWR from "swr";
import { fetcher } from "@/lib/api";
import { disconnectHashPack, isUserRejection, signInWithHashPack } from "@/lib/hashpack";
import { signInWithWallet, signOut as apiSignOut, walletErrorMessage } from "@/lib/wallet";

/** HashPack (a Hedera account, 0.0.x) or an EVM browser wallet such as MetaMask (0x...). */
export type WalletKind = "hashpack" | "evm";

interface AuthState {
  /** The signed-in user: a Hedera account id (0.0.x) or a lower-case 0x address; null for a visitor. */
  address: string | null;
  /** True when the signed-in wallet is one of the server's owner wallets. */
  operator: boolean;
  loading: boolean;
  busy: boolean;
  error: string | null;
  /** WalletConnect pairing link to paste into HashPack when its browser extension is not installed. */
  pairingUri: string | null;
  /** Signs in with HashPack unless another wallet kind is asked for. */
  signIn: (kind?: WalletKind) => Promise<void>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const { data, isLoading, mutate } = useSWR<{ address: string | null; operator?: boolean }>("/auth/me", fetcher, { revalidateOnFocus: true });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pairingUri, setPairingUri] = useState<string | null>(null);

  const signIn = useCallback(
    async (kind: WalletKind = "hashpack") => {
      setBusy(true);
      setError(null);
      setPairingUri(null);
      try {
        const address = kind === "hashpack" ? await signInWithHashPack(setPairingUri) : await signInWithWallet();
        // Revalidates after setting the address: only the server knows whether this wallet is an owner.
        await mutate({ address });
      } catch (err) {
        setError(kind === "hashpack" ? (isUserRejection(err) ? null : err instanceof Error ? err.message : "sign-in failed") : walletErrorMessage(err));
      } finally {
        setBusy(false);
        setPairingUri(null);
      }
    },
    [mutate],
  );

  const signOut = useCallback(async () => {
    setBusy(true);
    try {
      await apiSignOut();
      await disconnectHashPack();
      await mutate({ address: null }, { revalidate: false });
    } finally {
      setBusy(false);
    }
  }, [mutate]);

  const value = useMemo<AuthState>(
    () => ({ address: data?.address ?? null, operator: data?.operator === true, loading: isLoading, busy, error, pairingUri, signIn, signOut }),
    [data, isLoading, busy, error, pairingUri, signIn, signOut],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside <AuthProvider>");
  return ctx;
}
