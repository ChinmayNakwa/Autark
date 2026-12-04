"use client";

import Link from "next/link";
import { PageIntro } from "@/components/page-intro";
import { Stat } from "@/components/stat";
import { StatusBadge } from "@/components/status-badge";
import { AddrLink, TxLink } from "@/components/tx-link";
import { amount, assetSymbol, clock } from "@/lib/format";
import { useInfo, useSales } from "@/lib/hooks";

/** Built-in Autark Export Desk — our orchestrating firm, not a random marketplace seller. */
const DESK_SERVICE = "travel-brief";

export default function DeskPage() {
  const { data: info } = useInfo();
  const { data, error, isLoading } = useSales();
  const sales = data?.sales ?? [];
  const sym = assetSymbol();

  const deskMeta = info?.sellers?.find((s) => s.id === DESK_SERVICE);
  const deskAccount = deskMeta?.payTo ?? "0.0.11710368";

  const revenueRows = sales.filter((s) => s.seller === DESK_SERVICE && s.status === "paid");
  const cogsRows = sales.filter((s) => s.payer === deskAccount && s.status === "paid" && s.seller !== DESK_SERVICE);

  const revenue = revenueRows.reduce((a, s) => a + Number(s.amount || 0), 0);
  const cogs = cogsRows.reduce((a, s) => a + Number(s.amount || 0), 0);
  const margin = revenue - cogs;
  const marginPct = revenue > 0 ? Math.round((margin / revenue) * 100) : 0;

  const cogsBySupplier = new Map<string, number>();
  for (const s of cogsRows) {
    cogsBySupplier.set(s.seller, (cogsBySupplier.get(s.seller) ?? 0) + Number(s.amount || 0));
  }

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-10">
      <PageIntro
        eyebrow="our firm · most profitable agent"
        title="Autark Export Desk"
        description="This is Autark's agent — not a random marketplace listing. Buyers pay the desk for a quote-pack; the desk hires specialist sellers (FX, city risk, brief writer), pays them on Hedera, and keeps the margin. We orchestrate; the desk is the profitable firm."
      />

      <div className="mb-6 rounded-2xl border border-primary/40 bg-primary/5 px-5 py-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="text-xs uppercase tracking-widest text-muted-foreground">Hedera account (earns + spends)</div>
            <div className="mt-1 font-mono text-lg">
              <AddrLink address={deskAccount} />
            </div>
            <div className="mt-2 text-sm text-muted-foreground">
              Service id <span className="font-mono text-foreground">{DESK_SERVICE}</span>
              {deskMeta?.endpoint ? (
                <>
                  {" · "}
                  <Link href="/marketplace" className="underline-offset-4 hover:underline">
                    listed in marketplace
                  </Link>
                </>
              ) : null}
            </div>
          </div>
          <div className="text-right">
            <div className="text-xs uppercase tracking-widest text-muted-foreground">Margin</div>
            <div className="text-3xl font-medium text-primary">
              {amount(margin)} {sym}
            </div>
            <div className="text-sm text-muted-foreground">{marginPct}% of revenue</div>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Revenue" value={`${amount(revenue)} ${sym}`} hint="buyers → desk" />
        <Stat label="COGS" value={`${amount(cogs)} ${sym}`} hint="desk → specialists" />
        <Stat label="Jobs sold" value={revenueRows.length} hint="settled quote-packs" />
        <Stat label="Supplier pays" value={cogsRows.length} hint="outbound x402" />
      </div>

      {error ? (
        <p className="mt-6 rounded-xl border border-bad/40 bg-bad/10 px-4 py-3 text-sm text-bad">
          {error instanceof Error ? error.message : "Failed to load desk books."}
        </p>
      ) : null}

      <section className="mt-8 grid gap-6 lg:grid-cols-2">
        <div>
          <h2 className="mb-3 text-xs uppercase tracking-widest text-muted-foreground">Revenue (earned)</h2>
          {!isLoading && !revenueRows.length ? (
            <p className="rounded-xl border border-border px-4 py-6 text-sm text-muted-foreground">
              No desk sales yet. On Run, ask for a Tokyo travel brief / quote-pack, or call the travel-brief seller.
            </p>
          ) : (
            <ul className="flex flex-col gap-2">
              {revenueRows.map((s) => (
                <li key={s.id} className="rounded-xl border border-border bg-card/40 px-3 py-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-xs text-muted-foreground">{clock(s.ts)}</span>
                    <StatusBadge status={s.status} />
                  </div>
                  <div className="mt-1 flex flex-wrap items-baseline justify-between gap-2">
                    <span className="text-sm">
                      from <AddrLink address={s.payer} />
                    </span>
                    <span className="font-mono text-primary">
                      +{amount(s.amount)} {sym}
                    </span>
                  </div>
                  <div className="mt-1">
                    <TxLink hash={s.tx_hash} />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div>
          <h2 className="mb-3 text-xs uppercase tracking-widest text-muted-foreground">COGS (spent on specialists)</h2>
          {cogsBySupplier.size ? (
            <div className="mb-3 flex flex-wrap gap-2">
              {[...cogsBySupplier.entries()].map(([id, units]) => (
                <span key={id} className="rounded-lg border border-border px-2 py-1 font-mono text-xs">
                  {id}: {amount(units)} {sym}
                </span>
              ))}
            </div>
          ) : null}
          {!isLoading && !cogsRows.length ? (
            <p className="rounded-xl border border-border px-4 py-6 text-sm text-muted-foreground">
              No supplier payments yet. When the desk completes a job it pays city-info / fx-rates / hindi-summary from its own account.
            </p>
          ) : (
            <ul className="flex flex-col gap-2">
              {cogsRows.map((s) => (
                <li key={s.id} className="rounded-xl border border-border bg-card/40 px-3 py-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-xs text-muted-foreground">{clock(s.ts)}</span>
                    <StatusBadge status={s.status} />
                  </div>
                  <div className="mt-1 flex flex-wrap items-baseline justify-between gap-2">
                    <span className="font-mono text-sm">{s.seller}</span>
                    <span className="font-mono text-bad">
                      −{amount(s.amount)} {sym}
                    </span>
                  </div>
                  <div className="mt-1">
                    <TxLink hash={s.tx_hash} />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      <p className="mt-8 max-w-2xl text-sm text-muted-foreground">
        Marketplace scrapers and junk sellers are demo counterparties — not our firm. Prize framing: the Export Desk
        earns from buyers, pays its own inputs on Hedera, and shows healthy books here.
      </p>
    </div>
  );
}
