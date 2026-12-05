"use client";

import Link from "next/link";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import useSWR from "swr";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { decideDca, fetcher, saveDcaSettings, sellDca } from "@/lib/api";
import type { DcaDecision, DcaView } from "@/lib/types";

const title = (d: DcaDecision) => (d.kind === "hold" ? `Wait on ${d.token}` : d.kind === "sell" ? `Sell ${d.token}` : `Buy ${(Number(d.amount) / 1e8).toFixed(2)} HBAR of ${d.token}`);

/** The savings side of the user's firm: their agent puts a share of earnings into coins, choosing when. */
export function DcaCard({ address }: { address: string }) {
  const [token, setToken] = useState("SAUCE");
  const { data, error, mutate } = useSWR<DcaView>([`/registry/mine/dca?token=${token}`, address], ([url]: [string]) => fetcher(url) as Promise<DcaView>, { refreshInterval: 30_000 });
  const [busy, setBusy] = useState<"decide" | "sell" | "save" | null>(null);
  // null = untouched, so the field follows the saved value until the user types.
  const [max, setMax] = useState<string | null>(null);
  const [share, setShare] = useState<string | null>(null);

  async function run(label: "decide" | "sell" | "save", action: () => Promise<string>) {
    setBusy(label);
    try {
      toast.success(await action());
      await mutate();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }
  const result = (d: DcaDecision) => `${title(d)}: ${d.status}`;

  function save(e: FormEvent) {
    e.preventDefault();
    const body = { maxBuyHbar: Number(max ?? data?.settings.maxBuyHbar), sharePct: Number(share ?? data?.settings.sharePct) };
    void run("save", async () => {
      await saveDcaSettings(body);
      setMax(null);
      setShare(null);
      return "Savings settings saved";
    });
  }

  if (data && !data.available) return null;

  return (
    <section className="mt-8">
      <h2 className="mb-3 text-xs uppercase tracking-widest text-muted-foreground">Your firm&apos;s savings</h2>
      <div className="rounded-xl border border-border bg-card/40 px-4 py-4 text-sm">
        <p>Save part of what your agents earn. Choose a share and a coin: your agent then decides when to buy, how much, or to wait, and never spends more than the share you set aside. It pays from your agent wallet, using your saved model or ours.</p>
        <fieldset className="mt-3 flex gap-2">
          <legend className="sr-only">Coin</legend>
          {(data?.tokens ?? ["SAUCE", "HLQT"]).map((t) => (
            <Button key={t} size="sm" type="button" variant={t === token ? "default" : "outline"} aria-pressed={t === token} disabled={busy !== null} onClick={() => setToken(t)}>
              {t}
            </Button>
          ))}
        </fieldset>
        {error ? <p className="mt-2 text-bad">{error instanceof Error ? error.message : "Could not load DCA."}</p> : null}
        {data ? (
          <>
            <dl className="mt-3 grid gap-3 sm:grid-cols-3">
              {[
                ["Earned", data.savings.earnedHbar, `by your listings, last ${data.savings.days} days`],
                ["Set aside", data.savings.setAsideHbar, `${data.settings.sharePct}% of earnings`],
                ["Saved so far", data.savings.savedHbar, `${data.savings.availableHbar.toFixed(2)} HBAR still to save`],
              ].map(([label, value, hint]) => (
                <div key={String(label)} className="rounded-lg border border-border/60 px-3 py-2">
                  <dt className="text-xs uppercase tracking-widest text-muted-foreground">{label}</dt>
                  <dd className="mt-1 font-mono">{Number(value).toFixed(3)} HBAR</dd>
                  <dd className="text-xs text-muted-foreground">{hint}</dd>
                </div>
              ))}
            </dl>

            <p className="mt-3 text-xs text-muted-foreground">
              {!data.safe
                ? `Buying is off for now: ${data.safety}.`
                : data.samples < data.samplesNeeded || data.vsAveragePct === null
                  ? `Collecting price history (${data.samples} of ${data.samplesNeeded} looks, about one every 10 minutes).`
                  : `${data.token} is ${Math.abs(data.vsAveragePct).toFixed(2)}% ${data.vsAveragePct < 0 ? "below" : "above"} its recent average.`}
              {" "}
              Your wallet has {data.walletHbar === null ? "no account yet" : `${data.walletHbar.toFixed(2)} HBAR`} and {data.held.toFixed(2)} {data.token}.
            </p>

            <form onSubmit={save} className="mt-3 flex flex-wrap items-end gap-3">
              <div className="text-xs text-muted-foreground">
                <label htmlFor="dca-share">Share of earnings to save (%)</label>
                <Input id="dca-share" className="mt-1 w-32 font-mono" inputMode="numeric" value={share ?? String(data.settings.sharePct)} onChange={(e) => setShare(e.target.value)} />
              </div>
              <div className="text-xs text-muted-foreground">
                <label htmlFor="dca-max">Most per buy (HBAR)</label>
                <Input id="dca-max" className="mt-1 w-32 font-mono" inputMode="decimal" value={max ?? String(data.settings.maxBuyHbar)} onChange={(e) => setMax(e.target.value)} />
              </div>
              <Button size="sm" variant="outline" type="submit" disabled={busy !== null}>
                {busy === "save" ? "Saving…" : "Save"}
              </Button>
            </form>

            {data.accountId ? (
              <div className="mt-3 flex flex-wrap items-center gap-3">
                <Button size="sm" disabled={busy !== null} onClick={() => run("decide", async () => result(await decideDca(token)))}>
                  {busy === "decide" ? "Deciding…" : "Decide now"}
                </Button>
                {data.held > 0 ? (
                  <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => run("sell", async () => result(await sellDca(token)))}>
                    {busy === "sell" ? "Selling…" : `Sell all ${data.token} to HBAR`}
                  </Button>
                ) : null}
                <span className="text-xs text-muted-foreground">
                  A buy is at least {data.ceiling.minBuyHbar} and at most {data.settings.maxBuyHbar} HBAR, plus about 0.5 in fees. Your first buy also pays a one-time fee to hold that coin. Testnet money.
                </span>
              </div>
            ) : (
              <p className="mt-3 text-muted-foreground">
                First{" "}
                <Link href="/run" className="text-primary underline-offset-4 hover:underline">
                  create and fund your agent wallet
                </Link>
                .
              </p>
            )}

            {data.decisions.length ? (
              <ul className="mt-4 flex flex-col gap-2">
                {data.decisions.map((d) => (
                  <li key={d.id} className="rounded-lg border border-border/60 px-3 py-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span>
                        <span className="font-mono text-xs text-muted-foreground">{new Date(d.ts).toLocaleString()}</span> {title(d)}
                      </span>
                      <span className="flex items-center gap-2">
                        <span className="text-xs text-muted-foreground">{d.source === "llm" ? "AI" : d.source}</span>
                        <StatusBadge status={d.status} />
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-muted-foreground">{d.reason}</p>
                    {d.note ? <p className="mt-1 text-xs text-warn">{d.note}</p> : null}
                    <div className="mt-1 flex flex-wrap gap-x-4 text-xs">
                      {d.steps.map((s) => (
                        <a key={s.hash + s.step} href={s.url} target="_blank" rel="noreferrer" className="underline-offset-4 hover:underline">
                          {s.step} ↗
                        </a>
                      ))}
                      {d.hcs_sequence != null ? <span className="text-muted-foreground">HCS seq {d.hcs_sequence}</span> : null}
                    </div>
                  </li>
                ))}
              </ul>
            ) : null}
          </>
        ) : null}
      </div>
    </section>
  );
}
