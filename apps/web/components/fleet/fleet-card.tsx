"use client";

import { motion } from "motion/react";
import { BadgeCheckIcon, CircleCheckIcon, CircleXIcon, ExternalLinkIcon, ShieldAlertIcon, TriangleAlertIcon } from "lucide-react";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { CategoryBadge } from "@/components/status-badge";
import { AddrLink } from "@/components/tx-link";
import { Badge } from "@/components/ui/badge";
import { usdc } from "@/lib/format";
import { transition } from "@/lib/motion";
import type { FleetMember } from "@/lib/types";
import { useRail } from "@/lib/use-rail";
import { cn } from "@/lib/utils";

/** The records a name holds on Sepolia, shown by their ENS keys, so what is on screen is what a resolver returns. */
function Record({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="truncate text-muted-foreground" title={k}>
        {k}
      </dt>
      <dd className="min-w-0 truncate text-foreground">{children}</dd>
    </>
  );
}

/** The HashScan network for an EVM chain id: Hedera mainnet is 295, testnet 296. */
const HASHSCAN_NETWORK: Record<string, string> = { "295": "mainnet", "296": "testnet" };

/** "eip155:296:0x8004…" -> where the agent's ERC-8004 entry can be seen. */
function registryLink(agentRegistry: string) {
  const [, chain, address] = agentRegistry.split(":");
  const hedera = HASHSCAN_NETWORK[chain ?? ""];
  return hedera ? `https://hashscan.io/${hedera}/contract/${address}` : `https://sepolia.etherscan.io/address/${address}`;
}

function Identity({ m }: { m: FleetMember }) {
  const date = (s: number | null) => (s ? new Date(s * 1000).toISOString().slice(0, 10) : "?");
  return (
    <div className="flex flex-col gap-2 rounded-md border border-border bg-muted/20 px-2.5 py-2 text-[11px]">
      <div>
        <div className="mb-1 flex items-center justify-between text-muted-foreground">
          <span>
            owned accounts <span className="font-mono">accounts[296]</span>
          </span>
          <span className="font-mono">ENSIP-28</span>
        </div>
        {m.ownedAccounts.length ? (
          <ul className="flex flex-col gap-0.5 font-mono">
            {m.ownedAccounts.map((o) => (
              <li key={o.address} className="flex items-center gap-1.5" title={o.reason ?? `consent signed by ${o.address}, valid until ${date(o.expiresAt)}`}>
                {o.verified ? <CircleCheckIcon className="size-3 shrink-0 text-ok" /> : <CircleXIcon className="size-3 shrink-0 text-bad" />}
                {o.accountId ? <AddrLink address={o.accountId} /> : <span>{o.address.slice(0, 10)}…</span>}
                <span className="truncate text-muted-foreground">
                  {o.accountId && o.accountId === m.payTo ? "payee · " : ""}
                  {o.verified ? `consented until ${date(o.expiresAt)}` : o.reason}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <span className="text-muted-foreground">none listed</span>
        )}
      </div>
      <div>
        <div className="mb-1 flex items-center justify-between text-muted-foreground">
          <span>agent registry</span>
          <span className="font-mono">ENSIP-25 · ERC-8004</span>
        </div>
        {m.registrations.length ? (
          m.registrations.map((r) => (
            <a
              key={`${r.agentRegistry}#${r.agentId}`}
              href={registryLink(r.agentRegistry)}
              target="_blank"
              rel="noreferrer"
              className="flex items-center gap-1.5 hover:underline"
              title={`ENS record: ${r.ensRecord ? "yes" : "no"} · registry names this name: ${r.registryNamesThis ?? "not read"}`}
            >
              {r.verified ? <BadgeCheckIcon className="size-3 shrink-0 text-ok" /> : <CircleXIcon className="size-3 shrink-0 text-bad" />}
              <span className="shrink-0 whitespace-nowrap font-mono">agent #{r.agentId}</span>
              <span className="min-w-0 truncate text-muted-foreground">
                {r.verified
                  ? "on Hedera, verified both ways"
                  : !r.ensRecord
                    ? "the name has no agent-registration record"
                    : "the registry entry does not name this name"}
              </span>
              <ExternalLinkIcon className="size-3 shrink-0 text-muted-foreground" />
            </a>
          ))
        ) : (
          <span className="text-muted-foreground">not registered</span>
        )}
      </div>
    </div>
  );
}

export function FleetCard({ m, index }: { m: FleetMember; index: number }) {
  const symbol = useRail().asset.symbol;
  const healthy = m.problems.length === 0;
  const follows = m.listing?.follows ?? false;
  const tone = !healthy ? "bad" : !follows ? "warn" : "ok";

  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ ...transition.base, delay: Math.min(index * 0.04, 0.32) }}
      className="h-full min-w-0"
    >
      <Card
        className={cn(
          "h-full ring-1",
          tone === "bad" ? "ring-bad/40" : tone === "warn" ? "ring-warn/40" : "ring-foreground/10",
        )}
      >
        <CardHeader>
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="truncate font-mono text-base font-medium">
                <span className="text-primary">{m.label}</span>
                <span className="text-muted-foreground">{m.name.slice(m.label.length)}</span>
              </div>
              <div className="font-mono text-[11px] text-muted-foreground">
                listing {m.serviceId ?? "none"}
              </div>
            </div>
            <div className="flex shrink-0 flex-wrap justify-end gap-1">
              {m.category ? <CategoryBadge category={m.category} /> : null}
              <Badge
                variant="outline"
                className={cn(
                  "font-mono text-[11px]",
                  m.status === "active" ? "border-ok/40 bg-ok/10 text-ok" : "border-warn/40 bg-warn/10 text-warn",
                )}
              >
                {m.status ?? "no status"}
              </Badge>
            </div>
          </div>
          <div className="text-xs text-muted-foreground">{m.description || "No description."}</div>
        </CardHeader>

        <CardContent className="flex flex-col gap-3">
          <div className="flex items-baseline gap-1">
            <span className="font-mono text-2xl text-primary">{m.price ? usdc(m.price) : "—"}</span>
            <span className="text-xs text-muted-foreground">{symbol} / call</span>
            <span className="ml-auto font-mono text-[11px] text-muted-foreground">
              {m.sales.calls} paid call{m.sales.calls === 1 ? "" : "s"} · {usdc(m.sales.paid)} {symbol}
            </span>
          </div>

          <dl className="grid grid-cols-[minmax(0,9.5rem)_minmax(0,1fr)] gap-x-3 gap-y-1 font-mono text-[11px]">
            <Record k={`addr (${m.network ?? "?"})`}>
              <AddrLink address={m.payTo} />
            </Record>
            <Record k="agent-endpoint[web]">
              <span title={m.endpoint ?? undefined}>{m.endpoint ?? "—"}</span>
            </Record>
            {m.mcpEndpoint ? (
              <Record k="agent-endpoint[mcp]">
                <span title={m.mcpEndpoint}>{m.mcpEndpoint}</span>
              </Record>
            ) : null}
            <Record k="payment-preference">{m.acceptsAssets.length ? m.acceptsAssets.join(", ") : "—"}</Record>
            <Record k="agent-context">
              {m.asset === "0.0.0" ? "HBAR" : m.asset} on {m.network}
            </Record>
          </dl>

          <Identity m={m} />

          {healthy ? (
            <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
              <CircleCheckIcon className="size-3 text-ok" />
              records agree, and the payee signed its consent to this name
            </div>
          ) : (
            <div className="flex items-start gap-1.5 rounded-md border border-bad/30 bg-bad/10 px-2 py-1 text-[11px] text-bad">
              <ShieldAlertIcon className="mt-0.5 size-3 shrink-0" />
              <span>Not hireable: {m.problems.join("; ")}</span>
            </div>
          )}

          {!m.listing ? (
            <div className="flex items-start gap-1.5 rounded-md border border-warn/30 bg-warn/10 px-2 py-1 text-[11px] text-warn">
              <TriangleAlertIcon className="mt-0.5 size-3 shrink-0" />
              <span>Names a listing this marketplace does not have.</span>
            </div>
          ) : follows ? (
            <div className="text-[11px] text-muted-foreground">
              The marketplace listing pays this account
              {m.listing.verification === "verified" ? ", and its 402 was checked against it." : ` (402 ${m.listing.verification}).`}
            </div>
          ) : (
            <div className="flex items-start gap-1.5 rounded-md border border-warn/30 bg-warn/10 px-2 py-1 text-[11px] text-warn">
              <TriangleAlertIcon className="mt-0.5 size-3 shrink-0" />
              <span>
                The listing pays <span className="font-mono">{m.listing.payTo}</span>, not the account this name gives. Payments
                to it are refused until they match.
              </span>
            </div>
          )}

          <a
            href={`https://sepolia.app.ens.domains/${m.name}`}
            target="_blank"
            rel="noreferrer"
            className="mt-auto inline-flex items-center gap-1 self-start text-[11px] text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
          >
            {m.name} in the ENS app
            <ExternalLinkIcon className="size-3" />
          </a>
        </CardContent>
      </Card>
    </motion.div>
  );
}
