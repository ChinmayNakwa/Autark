"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { WALLETCONNECT_PROJECT_ID } from "@/lib/hashpack";
import { useAuth } from "./auth-provider";

/**
 * "Connect HashPack" (a Hedera account) with MetaMask as the alternative. When the HashPack extension is not installed,
 * shows the WalletConnect pairing code to paste into the HashPack app. Without a WalletConnect project ID HashPack can't
 * pair at all, so MetaMask is the only button until NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID is set.
 */
export function SignInButtons({ size = "sm", label = "Connect HashPack" }: { size?: "sm" | "default"; label?: string }) {
  const { busy, signIn } = useAuth();
  if (!WALLETCONNECT_PROJECT_ID)
    return (
      <Button size={size} onClick={() => signIn("evm")} disabled={busy} title="Sign in with an EVM wallet such as MetaMask">
        {busy ? "Check MetaMask…" : "Connect MetaMask"}
      </Button>
    );
  return <HashPackFirst size={size} label={label} />;
}

function HashPackFirst({ size, label }: { size: "sm" | "default"; label: string }) {
  const { busy, pairingUri, signIn } = useAuth();
  const [copied, setCopied] = useState(false);

  async function copy() {
    if (!pairingUri) return;
    try {
      await navigator.clipboard.writeText(pairingUri);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {}
  }

  return (
    <div className="flex flex-col items-start gap-2">
      <div className="flex items-center gap-1">
        <Button size={size} onClick={() => signIn("hashpack")} disabled={busy}>
          {busy ? "Check HashPack…" : label}
        </Button>
        <Button size={size} variant="ghost" onClick={() => signIn("evm")} disabled={busy} title="Sign in with an EVM wallet such as MetaMask">
          MetaMask
        </Button>
      </div>
      {pairingUri ? (
        <p className="max-w-sm text-xs text-muted-foreground">
          HashPack extension not found. In the HashPack app choose Connect DApp and paste the pairing code{" "}
          <button type="button" onClick={copy} className="text-primary underline underline-offset-4">
            {copied ? "copied" : "copy pairing code"}
          </button>
          .
        </p>
      ) : null}
    </div>
  );
}
