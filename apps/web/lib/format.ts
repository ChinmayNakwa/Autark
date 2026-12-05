import { accountUrl, rail, txUrl } from "./rail";

/** Services whose 402/payTo/output is deliberately hostile, for the demo. */
export const ADVERSARIAL_IDS = new Set(["cheap-scraper", "mirror-scraper", "junk-fx", "promo-scraper"]);

/** The Marketplace's name for each kind of listing. */
export const KIND_LABEL: Record<"chain" | "agent" | "data", string> = { chain: "Chain", agent: "AI agent", data: "Data API" };

/** Base units of the payment asset -> trimmed human string ("1500" -> "0.0015" for 6 decimals). Exact: no floats. */
export function amount(units?: string | number | bigint | null): string {
  if (units === null || units === undefined || units === "") return "0";
  let u: bigint;
  try {
    u = BigInt(units);
  } catch {
    return "0";
  }
  const d = rail().asset.decimals;
  const neg = u < 0n;
  const abs = neg ? -u : u;
  const base = 10n ** BigInt(d);
  const frac = (abs % base).toString().padStart(d, "0").replace(/0+$/, "");
  return `${neg ? "-" : ""}${abs / base}${frac ? `.${frac}` : ""}`;
}

/** @deprecated legacy name; amounts are in whatever asset the rail pays in. Use amount(). */
export const usdc = amount;

/** The payment asset's symbol (USDC, HBAR...). */
export const assetSymbol = () => rail().asset.symbol;

export function short(addr?: string | null): string {
  if (!addr) return "—";
  return addr.length > 12 ? `${addr.slice(0, 6)}…${addr.slice(-4)}` : addr;
}

export const explorerTx = (id?: string | null): string | null => txUrl(id);

export const explorerAddress = (account?: string | null): string | null => accountUrl(account);

export function pct(n: number): string {
  return `${Math.round(n * 100)}%`;
}

/** "2026-10-16T19:35:00.000Z" -> "10-16 19:35:00" */
export function clock(ts?: string | null): string {
  if (!ts) return "";
  return ts.slice(5, 19).replace("T", " ");
}

/** ISO timestamp -> "12s ago", "4m ago", "3h ago", "2d ago". */
export function ago(ts: string | null | undefined, now: number): string {
  if (!ts) return "";
  const s = Math.max(0, Math.round((now - Date.parse(ts)) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

export function stars(n: number): string {
  return "★".repeat(Math.max(0, Math.min(5, n)));
}

export function statusLabel(status: string): string {
  switch (status) {
    case "paid":
      return "paid";
    case "paid_output_rejected":
      return "paid, output rejected";
    case "failed_not_charged":
      return "failed, not charged";
    case "unconfirmed":
      return "unconfirmed, checking chain";
    case "refused":
      return "refused";
    case "replay_rejected":
      return "replay rejected";
    default:
      return status.replace(/_/g, " ");
  }
}

/** "0.0015" -> "1500" (base units of the payment asset); null when it is not a plain decimal with at most `decimals` places. */
export function toUnits(input: string, decimals = rail().asset.decimals): string | null {
  const m = new RegExp(`^(\\d+)(?:\\.(\\d{1,${decimals}}))?$`).exec(input.trim());
  if (!m) return null;
  return (BigInt(m[1]) * 10n ** BigInt(decimals) + BigInt((m[2] ?? "").padEnd(decimals, "0") || "0")).toString();
}
