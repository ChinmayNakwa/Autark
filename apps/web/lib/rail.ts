import type { Info } from "./types";

/** What payments run on: network, asset and where its transactions can be looked up. Comes from GET /api/info. */
export interface Rail {
  network: string;
  asset: { id: string; symbol: string; decimals: number };
  /** Prefix for a transaction link; the transaction id is appended. */
  explorerTx: string;
}

/**
 * Until /api/info answers, and for anything rendered before it does: the same defaults as the API's config (HBAR on
 * Hedera testnet, 8 decimals, HashScan). Plain formatting helpers (amount(), assetSymbol()) read this during render, so
 * it must match what the API pays in, or amounts show with the wrong decimals until a component re-renders.
 * An API on another asset sets the same values here at build time (NEXT_PUBLIC_* are inlined on server and client alike,
 * so hydration still matches), e.g. NEXT_PUBLIC_PAYMENT_ASSET=0.0.429274 NEXT_PUBLIC_PAYMENT_ASSET_DECIMALS=6
 * NEXT_PUBLIC_PAYMENT_ASSET_SYMBOL=USDC for testnet USDC.
 */
const DEFAULT_NETWORK = process.env.NEXT_PUBLIC_PAYMENT_NETWORK || "hedera:testnet";
const DEFAULT_ASSET = process.env.NEXT_PUBLIC_PAYMENT_ASSET || "0.0.0";
const DEFAULT_HBAR = DEFAULT_ASSET === "0.0.0";

export const DEFAULT_RAIL: Rail = {
  network: DEFAULT_NETWORK,
  asset: {
    id: DEFAULT_ASSET,
    symbol: process.env.NEXT_PUBLIC_PAYMENT_ASSET_SYMBOL || (DEFAULT_HBAR ? "HBAR" : "USDC"),
    decimals: Number(process.env.NEXT_PUBLIC_PAYMENT_ASSET_DECIMALS || (DEFAULT_HBAR ? 8 : 6)),
  },
  explorerTx: DEFAULT_NETWORK.startsWith("hedera:") ? `https://hashscan.io/${DEFAULT_NETWORK.split(":")[1]}/transaction/` : "",
};

let current: Rail = DEFAULT_RAIL;

/** Called by RailSync (after render) when /api/info arrives. */
export function setRail(r: Rail) {
  current = r;
}

/** The rail as last reported by the server (module-wide, so plain formatting helpers can use it). */
export const rail = (): Rail => current;

export function railFromInfo(info: Pick<Info, "network" | "asset" | "explorerTx"> | undefined): Rail {
  if (!info?.asset || typeof info.asset !== "object") return DEFAULT_RAIL;
  return { network: info.network, asset: info.asset, explorerTx: info.explorerTx ?? "" };
}

export const isHedera = (network = current.network) => network.startsWith("hedera:");

/** "0.0.123@1700000000.123456789" -> "0.0.123-1700000000-123456789", the form HashScan links use. */
export function hashscanTxId(id: string): string {
  const m = /^(\d+\.\d+\.\d+)@(\d+)\.(\d+)$/.exec(id);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : id;
}

/** Link to a transaction on the rail's explorer, or null without an id or an explorer. */
export function txUrl(id?: string | null, r: Rail = current): string | null {
  if (!id || !r.explorerTx) return null;
  return `${r.explorerTx}${isHedera(r.network) ? hashscanTxId(id) : id}`;
}

/** Link to an account (Hedera 0.0.x or an EVM address) on the rail's explorer. */
export function accountUrl(account?: string | null, r: Rail = current): string | null {
  if (!account || !r.explorerTx) return null;
  return r.explorerTx.replace(/\/(transaction|tx)\/$/, isHedera(r.network) ? "/account/" : "/address/") + account;
}

/** Hedera's EVM address for an HTS token or account id (the "long-zero" form): 0.0.429274 -> 0x…068cda. */
export function longZeroAddress(id: string): `0x${string}` {
  const num = BigInt(id.split(".").at(-1) ?? "0");
  return `0x${num.toString(16).padStart(40, "0")}`;
}
