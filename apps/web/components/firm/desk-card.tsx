"use client";

import { useState } from "react";
import { toast } from "sonner";
import useSWR from "swr";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { createMyDesk, fetcher, fundMyDesk } from "@/lib/api";

interface MyDesk {
  hasDesk: boolean;
  name: string | null;
  books: { accountId: string; status: string; balanceDisplay: string; runwayHours: number; revenueDisplay: string; cogsDisplay: string; marginDisplay: string; jobsSold: number; priceDisplay: string } | null;
}

/** The user's own Export Desk: its own account and books, funded from their agent wallet (or by their CFO). */
export function DeskCard({ address }: { address: string }) {
  const { data, mutate } = useSWR<MyDesk>(["/registry/mine/desk", address], ([url]: [string]) => fetcher(url) as Promise<MyDesk>, { refreshInterval: 30_000 });
  const [amount, setAmount] = useState("2");
  const [busy, setBusy] = useState(false);
  async function run(fn: () => Promise<string>) {
    setBusy(true);
    try {
      toast.success(await fn());
      await mutate();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }
  const b = data?.books;
  return (
    <section className="mt-8">
      <h2 className="mb-3 text-xs uppercase tracking-widest text-muted-foreground">Your desk</h2>
      <div className="rounded-xl border border-border bg-card/40 px-4 py-4 text-sm">
        <p>An Export Desk of your own: it sells travel quote-packs, hires its suppliers, and keeps its own books. Its float is separate from your agent wallet.</p>
        {data && !data.hasDesk ? (
          <Button className="mt-3" size="sm" disabled={busy} onClick={() => run(async () => (await createMyDesk(), "Your desk is open"))}>
            Open my desk
          </Button>
        ) : null}
        {data?.hasDesk && b ? (
          <>
            <p className="mt-3 font-mono text-xs text-muted-foreground">
              {data.name} · {b.accountId} · {b.status} · price {b.priceDisplay}
            </p>
            <dl className="mt-3 grid gap-3 sm:grid-cols-4">
              {[
                ["Float", b.balanceDisplay, `${b.runwayHours}h runway`],
                ["Revenue", b.revenueDisplay, `${b.jobsSold} jobs`],
                ["Supplier costs", b.cogsDisplay, ""],
                ["Margin", b.marginDisplay, ""],
              ].map(([k, v, h]) => (
                <div key={k} className="rounded-lg border border-border/60 px-3 py-2">
                  <dt className="text-xs uppercase tracking-widest text-muted-foreground">{k}</dt>
                  <dd className="mt-1 font-mono">{v}</dd>
                  <dd className="text-xs text-muted-foreground">{h}</dd>
                </div>
              ))}
            </dl>
            <div className="mt-3 flex items-end gap-2">
              <label className="text-xs text-muted-foreground">
                Fund from my agent wallet
                <Input type="number" min="0.5" step="0.5" max="20" value={amount} onChange={(e) => setAmount(e.target.value)} />
              </label>
              <Button size="sm" disabled={busy} onClick={() => run(async () => ((await fundMyDesk(Number(amount))), "Desk funded"))}>
                Fund
              </Button>
            </div>
          </>
        ) : null}
      </div>
    </section>
  );
}
