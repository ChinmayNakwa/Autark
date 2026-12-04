"use client";

import Link from "next/link";
import { PageIntro } from "@/components/page-intro";
import { Stat } from "@/components/stat";
import { StatusBadge } from "@/components/status-badge";
import { AddrLink, TxLink } from "@/components/tx-link";
import { assetSymbol, clock } from "@/lib/format";
import { useDeskBooks } from "@/lib/hooks";

/** Built-in Autark Export Desk — our orchestrating firm, not a random marketplace seller. */
const DESK_SERVICE = "travel-brief";

export default function DeskPage() {
  const { data: books, error, isLoading } = useDeskBooks();
  const sym = books?.assetSymbol ?? assetSymbol();
  const deskAccount = books?.accountId || "—";

  const status = books?.status ?? "active";
  const runway = books?.runwayHours ?? 0;

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-10">
      <PageIntro
        eyebrow="our firm · most profitable agent"
        title="Autark Export Desk"
        description="This is Autark's agent — not a random marketplace listing. Buyers pay the desk for a quote-pack; the desk hires specialist sellers via ENS (city, FX, Hindi), pays them on Hedera, publishes books on HCS, and keeps the margin under solvency rules."
      />

      <div className="mb-6 rounded-2xl border border-primary/40 bg-primary/5 px-5 py-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="text-xs uppercase tracking-widest text-muted-foreground">Hedera account (earns + spends)</div>
            <div className="mt-1 font-mono text-lg">
              <AddrLink address={deskAccount} />
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
              <span>
                Service <span className="font-mono text-foreground">{DESK_SERVICE}</span>
                {books?.agent ? (
                  <>
                    {" · "}
                    <span className="font-mono text-foreground">{books.agent}</span>
                  </>
                ) : null}
              </span>
              <StatusBadge status={status} />
              <Link href="/marketplace" className="underline-offset-4 hover:underline">
                marketplace
              </Link>
              {books?.hcsExplorer ? (
                <a href={books.hcsExplorer} target="_blank" rel="noreferrer" className="underline-offset-4 hover:underline">
                  HCS topic
                </a>
              ) : null}
            </div>
            {books?.note ? <p className="mt-2 text-xs text-muted-foreground">{books.note}</p> : null}
          </div>
          <div className="text-right">
            <div className="text-xs uppercase tracking-widest text-muted-foreground">Margin</div>
            <div className="text-3xl font-medium text-primary">
              {books ? `${books.marginDisplay} ${sym}` : "—"}
            </div>
            <div className="text-sm text-muted-foreground">{books ? `${books.marginPct}% of revenue` : ""}</div>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <Stat label="Revenue" value={books ? `${books.revenueDisplay} ${sym}` : "—"} hint="buyers → desk" />
        <Stat label="COGS" value={books ? `${books.cogsDisplay} ${sym}` : "—"} hint="desk → specialists" />
        <Stat label="Balance" value={books ? `${books.balanceDisplay} ${sym}` : "—"} hint="desk float" />
        <Stat label="Runway" value={books ? `${runway}h` : "—"} hint="at 1 job/hour" />
        <Stat label="Price" value={books ? `${books.priceDisplay} ${sym}` : "—"} hint={books ? `${books.priceBps} bps` : "listing"} />
        <Stat label="Jobs sold" value={books?.jobsSold ?? "—"} hint="settled quote-packs" />
      </div>

      {error ? (
        <p className="mt-6 rounded-xl border border-bad/40 bg-bad/10 px-4 py-3 text-sm text-bad">
          {error instanceof Error ? error.message : "Failed to load desk books."}
        </p>
      ) : null}

      <section className="mt-8 grid gap-6 lg:grid-cols-2">
        <div>
          <h2 className="mb-3 text-xs uppercase tracking-widest text-muted-foreground">Revenue (earned)</h2>
          {!isLoading && !(books?.revenue.length) ? (
            <p className="rounded-xl border border-border px-4 py-6 text-sm text-muted-foreground">
              No desk sales yet. On Run, ask for a Tokyo travel brief / quote-pack, or call the travel-brief seller.
            </p>
          ) : (
            <ul className="flex flex-col gap-2">
              {(books?.revenue ?? []).map((s) => (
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
                      +{s.amountDisplay} {sym}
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
          {!isLoading && !(books?.cogs.length) ? (
            <p className="rounded-xl border border-border px-4 py-6 text-sm text-muted-foreground">
              No supplier payments yet. When the desk completes a job it pays city-info / fx-rates / hindi-summary from its own account.
            </p>
          ) : (
            <ul className="flex flex-col gap-2">
              {(books?.cogs ?? []).map((s) => (
                <li key={s.id} className="rounded-xl border border-border bg-card/40 px-3 py-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-xs text-muted-foreground">{clock(s.ts)}</span>
                    <StatusBadge status={s.status} />
                  </div>
                  <div className="mt-1 flex flex-wrap items-baseline justify-between gap-2">
                    <span className="font-mono text-sm">{s.seller}</span>
                    <span className="font-mono text-bad">
                      −{s.amountDisplay} {sym}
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

      <section className="mt-8">
        <h2 className="mb-3 text-xs uppercase tracking-widest text-muted-foreground">
          Ledger events {books?.hcsTopic ? `(HCS ${books.hcsTopic})` : "(local SQLite · set HCS_LEDGER_TOPIC to publish)"}
        </h2>
        {!isLoading && !(books?.events.length) ? (
          <p className="rounded-xl border border-border px-4 py-6 text-sm text-muted-foreground">
            No status/revenue/COGS events yet. Completing a desk job publishes them for Chinmay&apos;s watcher and the Firm books.
          </p>
        ) : (
          <ul className="flex flex-col gap-2">
            {(books?.events ?? []).slice(0, 20).map((e) => (
              <li key={e.id} className="rounded-xl border border-border bg-card/40 px-3 py-3 font-mono text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-muted-foreground">{clock(e.ts)}</span>
                  <StatusBadge status={e.kind} />
                </div>
                <pre className="mt-2 overflow-x-auto whitespace-pre-wrap text-[11px] text-muted-foreground">
                  {JSON.stringify(e.payload, null, 0)}
                </pre>
                {e.hcs_tx_id ? (
                  <div className="mt-1">
                    <TxLink hash={e.hcs_tx_id} />
                    {e.sequence_number != null ? <span className="ml-2 text-muted-foreground">seq {e.sequence_number}</span> : null}
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      <p className="mt-8 max-w-2xl text-sm text-muted-foreground">
        Solvency: never take a job whose expected COGS ≥ price; runway under 6h raises price 20%; under 1h pauses the desk
        and publishes a status event for the ENS watcher. Prize framing: the Export Desk earns, spends, and shows healthy books here.
      </p>
    </div>
  );
}
