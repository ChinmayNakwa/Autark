"use client";

import { PageIntro } from "@/components/page-intro";
import { Stat } from "@/components/stat";
import { SalesTable } from "@/components/sales/sales-table";
import { useSales } from "@/lib/hooks";
import { amount, assetSymbol } from "@/lib/format";

/** The Export Desk (Most Profitable Agent) seller id. */
const DESK_ID = "travel-brief";

export default function SalesPage() {
  const { data, error, isLoading } = useSales();
  const sales = data?.sales ?? [];
  const paid = sales.filter((s) => s.status === "paid");
  const sym = assetSymbol();

  const totalUnits = paid.reduce((acc, s) => acc + Number(s.amount || "0"), 0);

  const bySeller = new Map<string, { paid: number; count: number }>();
  for (const s of paid) {
    const cur = bySeller.get(s.seller) ?? { paid: 0, count: 0 };
    cur.paid += Number(s.amount || "0");
    cur.count += 1;
    bySeller.set(s.seller, cur);
  }
  const ranked = [...bySeller.entries()].sort((a, b) => b[1].paid - a[1].paid);
  const desk = bySeller.get(DESK_ID);

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-10">
      <PageIntro
        eyebrow="seller side"
        title="Sales"
        description="Seller-side view: every payment our sellers received or refused. The Export Desk (travel-brief) is the profitable agent — it earns here, then spends on fx-rates / city-info / hindi-summary."
      />

      <div className="mb-6 rounded-2xl border border-primary/30 bg-primary/5 px-4 py-4">
        <div className="text-xs uppercase tracking-widest text-muted-foreground">
          Our firm · Autark Export Desk (not a random seller)
        </div>
        <div className="mt-1 flex flex-wrap items-end justify-between gap-6">
          <div>
            <div className="text-3xl font-medium">
              {amount(desk?.paid ?? 0)} {sym}
            </div>
            <div className="text-sm text-muted-foreground">
              desk revenue · {desk?.count ?? 0} job{(desk?.count ?? 0) === 1 ? "" : "s"}
              {!desk ? " — buy a quote-pack to book revenue" : ""}
            </div>
          </div>
          <a href="/desk" className="text-sm text-primary underline-offset-4 hover:underline">
            Open desk P&amp;L →
          </a>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat className="col-span-2 sm:col-span-1" label="Settled volume" value={`${amount(totalUnits)} ${sym}`} />
        <Stat label="Settled" value={paid.length} hint="paid receipts" />
        <Stat
          label="Not settled"
          value={sales.length - paid.length}
          hint="failed, refused or replayed"
        />
        <Stat
          className="col-span-2 sm:col-span-1"
          label="Sellers"
          value={new Set(sales.map((s) => s.seller)).size}
        />
      </div>

      {ranked.length ? (
        <section className="mt-6">
          <h2 className="mb-2 text-xs uppercase tracking-widest text-muted-foreground">Earnings by seller</h2>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {ranked.map(([id, v]) => (
              <div
                key={id}
                className={
                  "rounded-xl border px-3 py-3 " +
                  (id === DESK_ID ? "border-primary/40 bg-primary/5" : "border-border bg-card/40")
                }
              >
                <div className="flex items-baseline justify-between gap-2">
                  <span className="font-mono text-sm">{id}</span>
                  {id === DESK_ID ? <span className="text-[10px] uppercase tracking-wider text-primary">desk</span> : null}
                </div>
                <div className="mt-1 text-lg">
                  {amount(v.paid)} {sym}
                </div>
                <div className="text-xs text-muted-foreground">{v.count} paid call{v.count === 1 ? "" : "s"}</div>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      <section className="mt-6 min-h-[60svh]">
        {error ? (
          <p className="rounded-xl border border-bad/40 bg-bad/10 px-4 py-3 text-sm text-bad">
            {error instanceof Error ? error.message : "Failed to load sales."}
          </p>
        ) : (
          <SalesTable sales={isLoading && !sales.length ? [] : sales} loaded={!isLoading} />
        )}
      </section>
    </div>
  );
}
