import { ExternalLinkIcon } from "lucide-react";
import { explorerAddress, explorerTx, short } from "@/lib/format";

/** A transaction on the rail's explorer (HashScan on Hedera). */
export function TxLink({ hash }: { hash?: string | null }) {
  const href = explorerTx(hash);
  if (!hash) return <span className="text-muted-foreground">—</span>;
  if (!href) return <span className="font-mono text-xs">{short(hash)}</span>;
  return (
    <a href={href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-mono text-xs text-foreground underline-offset-4 hover:underline">
      {short(hash)}
      <ExternalLinkIcon className="size-3 text-muted-foreground" />
    </a>
  );
}

/** An account (Hedera 0.0.x or 0x address) on the rail's explorer. */
export function AddrLink({ address }: { address?: string | null }) {
  const href = explorerAddress(address);
  if (!address) return <span className="text-muted-foreground">—</span>;
  return (
    <a
      href={href ?? undefined}
      target="_blank"
      rel="noreferrer"
      className="font-mono text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
      title={address}
    >
      {short(address)}
    </a>
  );
}
