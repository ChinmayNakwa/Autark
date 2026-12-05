"use client";

import Link from "next/link";
import useSWR from "swr";
import { useAuth } from "@/components/auth/auth-provider";
import { SignInButtons } from "@/components/auth/sign-in-buttons";
import { ActivityLog } from "@/components/firm/activity-log";
import { DcaCard } from "@/components/firm/dca-card";
import { LimitsCard } from "@/components/firm/limits-card";
import { StartHere } from "@/components/firm/start-here";
import { PauseButton } from "@/components/firm/pause-button";
import { Proposals } from "@/components/firm/proposals";
import { PageIntro } from "@/components/page-intro";
import { Stat } from "@/components/stat";
import { fetcher } from "@/lib/api";
import { amount, assetSymbol } from "@/lib/format";
import type { FirmView } from "@/lib/types";

const KIND: Record<FirmView["listings"][number]["kind"], string> = { chain: "Chain", agent: "AI agent", mcp: "MCP tool", external: "Your endpoint" };

export default function FirmPage() {
  const { address, loading } = useAuth();
  // Keyed by the wallet too, so one wallet's figures are never shown to the next one signed in on this browser.
  const { data, error, mutate } = useSWR<FirmView>(address ? ["/registry/mine/firm", address] : null, ([url]: [string]) => fetcher(url) as Promise<FirmView>, {
    refreshInterval: 15_000,
  });
  const sym = assetSymbol();
  const money = (units: string | null | undefined) => (units == null ? "—" : `${amount(units)} ${sym}`);

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-10">
      <PageIntro
        eyebrow="your agents · your money"
        title="My firm"
        description="What your listings earn and cost, what your agent wallet holds, and what needs your attention. Suggested changes wait for your approval. Nothing on this page moves money by itself: savings are bought only when you press the button."
      />

      {!address ? (
        loading ? null : (
          <div className="rounded-xl border border-border px-4 py-6">
            <p className="mb-3 text-sm text-muted-foreground">Sign in with your wallet to see your own agents.</p>
            <SignInButtons />
            <p className="mt-3 text-sm text-muted-foreground">
              Just looking? See{" "}
              <Link href="/desk" className="text-primary underline-offset-4 hover:underline">
                Autark&apos;s own live fleet
              </Link>
              .
            </p>
          </div>
        )
      ) : error ? (
        <p className="rounded-xl border border-bad/40 bg-bad/10 px-4 py-3 text-sm text-bad">{error instanceof Error ? error.message : "Could not load your firm."}</p>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Stat label="Earned" value={money(data?.totals.earned)} hint={data ? `${data.totals.sales} ${data.totals.sales === 1 ? "sale" : "sales"} · ${data.windowDays} days` : ""} />
            <Stat label="Spent" value={money(data?.totals.spent)} hint="by your agent wallet" />
            <Stat label="Agent wallet" value={money(data?.wallet.balance)} hint={data ? (data.wallet.accountId ?? "no account yet") : ""} />
            <Stat label="Runway" value={data?.wallet.runwayDays != null ? `${data.wallet.runwayDays} days` : "—"} hint="at last week's spend" />
          </div>

          {data && !data.listings.length ? <StartHere hasWallet={Boolean(data.wallet.accountId)} /> : null}

          {data?.proposals.length ? <Proposals proposals={data.proposals} onDecided={() => mutate()} /> : null}

          {data?.advice.length ? (
            <section className="mt-8">
              <h2 className="mb-3 text-xs uppercase tracking-widest text-muted-foreground">Needs your attention</h2>
              <ul className="flex flex-col gap-2">
                {data.advice.map((a) => (
                  <li
                    key={`${a.listingId}-${a.text}`}
                    className={`rounded-xl border px-4 py-3 text-sm ${a.level === "warn" ? "border-warn/40 bg-warn/5" : "border-border text-muted-foreground"}`}
                  >
                    {a.text}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {/* Keyed by the wallet, so a half-typed limit never carries over to another one. */}
          {data ? <LimitsCard key={address} limits={data.limits} onSaved={() => mutate()} /> : null}

          <DcaCard key={`dca-${address}`} address={address} />

          <section className="mt-8">
            <h2 className="mb-3 text-xs uppercase tracking-widest text-muted-foreground">Your listings</h2>
            {data && !data.listings.length ? (
              <p className="rounded-xl border border-border px-4 py-6 text-sm text-muted-foreground">Nothing listed yet.</p>
            ) : (
              <div className="overflow-x-auto rounded-xl border border-border">
                <table className="w-full text-sm">
                  <thead className="bg-muted/30 text-left text-[11px] uppercase tracking-widest text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2">Listing</th>
                      <th className="px-3 py-2">Price</th>
                      <th className="px-3 py-2">Sales</th>
                      <th className="px-3 py-2">Earned</th>
                      <th className="px-3 py-2">Paid to others</th>
                      <th className="px-3 py-2">Buyers</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(data?.listings ?? []).map((l) => (
                      <tr key={l.id} className="border-t border-border/60 align-top">
                        <td className="px-3 py-2">
                          {l.name}
                          <div className="text-xs text-muted-foreground">{KIND[l.kind]}</div>
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 font-mono text-xs">{money(l.price)}</td>
                        <td className="px-3 py-2 font-mono text-xs">{l.sales}</td>
                        <td className="whitespace-nowrap px-3 py-2 font-mono text-xs">
                          {money(l.earned)}
                          {l.earningsSource === "autark" ? <div className="font-sans text-muted-foreground">through Autark only</div> : null}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 font-mono text-xs">{l.kind === "chain" ? money(l.cost) : "—"}</td>
                        <td className="whitespace-nowrap px-3 py-2">
                          <PauseButton id={l.id} name={l.name} paused={l.paused} onChanged={() => mutate()} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {data?.activity.length ? <ActivityLog activity={data.activity} /> : null}
        </>
      )}
    </div>
  );
}
