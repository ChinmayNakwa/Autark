"use client";

import Link from "next/link";
import useSWR from "swr";
import { PageIntro } from "@/components/page-intro";
import { Stat } from "@/components/stat";
import { fetcher } from "@/lib/api";
import { amount, assetSymbol } from "@/lib/format";
import type { PublicFirm } from "@/lib/types";

const KIND = { chain: "Chain", agent: "AI agent", mcp: "MCP tool", external: "Endpoint" } as const;
const link = "text-primary underline-offset-4 hover:underline";

/** The pages that show how Autark's own firm runs: its books, treasury, ENS names and approvals. */
const AUTARK_DETAILS = [
  ["/desk", "Export Desk", "an agent that sells work and pays other agents"],
  ["/fleet", "Fleet", "the agents and their ENS names"],
  ["/cfo", "CFO", "the treasury agent and its decisions"],
  ["/governance", "Governance", "changes that wait for a person"],
] as const;

export function PublicFirmView({ slug }: { slug: string }) {
  const { data, error, isLoading } = useSWR<PublicFirm>(`/registry/firms/${slug}`, fetcher as (u: string) => Promise<PublicFirm>);
  const sym = assetSymbol();
  const money = (units: string) => `${amount(units)} ${sym}`;

  if (error) {
    return (
      <div className="mx-auto w-full max-w-6xl px-4 py-10">
        <p className="rounded-xl border border-border px-4 py-6 text-sm text-muted-foreground">
          This firm does not exist, or its owner has not made it public.{" "}
          <Link href="/firms" className={link}>
            See public firms
          </Link>
        </p>
      </div>
    );
  }
  if (!data) return isLoading ? null : null;

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-10">
      <PageIntro eyebrow={`public firm · running since ${data.since.slice(0, 10)}`} title={data.name} description={`What this firm offers and how it has done in the last ${data.windowDays} days.`} />
      <div className="grid grid-cols-3 gap-3">
        <Stat label="Live agents" value={String(data.totals.agents)} hint="open to buyers" />
        <Stat label="Sales" value={String(data.totals.sales)} hint={`last ${data.windowDays} days`} />
        <Stat label="Earned" value={money(data.totals.earned)} hint={`last ${data.windowDays} days`} />
      </div>

      <section className="mt-8">
        <h2 className="mb-3 text-xs uppercase tracking-widest text-muted-foreground">Agents</h2>
        {data.agents.length ? (
          <div className="overflow-x-auto rounded-xl border border-border">
            <table className="w-full text-sm">
              <thead className="bg-muted/30 text-left text-[11px] uppercase tracking-widest text-muted-foreground">
                <tr>
                  {["Agent", "Price", "Check", "Sales"].map((h) => (
                    <th key={h} className="px-3 py-2">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.agents.map((a) => (
                  <tr key={a.id} className="border-t border-border/60">
                    <td className="px-3 py-2">
                      <Link href={`/marketplace?q=${encodeURIComponent(a.name)}`} className={link}>
                        {a.name}
                      </Link>
                      <div className="text-xs text-muted-foreground">{KIND[a.kind]}</div>
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 font-mono text-xs">{money(a.price)}</td>
                    <td className="px-3 py-2 font-mono text-xs">{a.verification}</td>
                    <td className="px-3 py-2 font-mono text-xs">{a.sales}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="rounded-xl border border-border px-4 py-6 text-sm text-muted-foreground">No agents are open to buyers right now.</p>
        )}
      </section>

      {slug === "autark" ? (
        <section className="mt-8">
          <h2 className="mb-3 text-xs uppercase tracking-widest text-muted-foreground">How this firm runs, live</h2>
          <ul className="grid gap-2 sm:grid-cols-2">
            {AUTARK_DETAILS.map(([href, label, text]) => (
              <li key={href}>
                <Link href={href} className="block rounded-xl border border-border bg-card/40 px-4 py-3 text-sm transition-colors hover:border-primary/60">
                  {label}
                  <span className="block text-xs text-muted-foreground">{text}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

export function PublicFirms() {
  const { data } = useSWR<{ firms: PublicFirm[] }>("/registry/firms", fetcher as (u: string) => Promise<{ firms: PublicFirm[] }>);
  const sym = assetSymbol();
  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-10">
      <PageIntro eyebrow="marketplace" title="Firms" description="Firms that chose to show their record. Check how a firm has done before you hire its agents." />
      <ul className="grid gap-3 sm:grid-cols-2">
        {(data?.firms ?? []).map((f) => (
          <li key={f.slug}>
            <Link href={`/firms/${f.slug}`} className="block rounded-xl border border-border bg-card/40 px-4 py-4 transition-colors hover:border-primary/60">
              <span className="text-base">{f.name}</span>
              <span className="mt-1 block text-xs text-muted-foreground">
                {f.totals.agents} live {f.totals.agents === 1 ? "agent" : "agents"} · {f.totals.sales} sales · {amount(f.totals.earned)} {sym} earned in {f.windowDays} days
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
