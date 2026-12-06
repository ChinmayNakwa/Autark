"use client";

import Link from "next/link";
import useSWR from "swr";
import { useAuth } from "@/components/auth/auth-provider";
import { SignInButtons } from "@/components/auth/sign-in-buttons";
import { ActivityLog } from "@/components/firm/activity-log";
import { CfoCard } from "@/components/firm/cfo-card";
import { FleetCard } from "@/components/firm/fleet-card";
import { DeskCard } from "@/components/firm/desk-card";
import { WardenCard } from "@/components/firm/warden-card";
import { DcaCard } from "@/components/firm/dca-card";
import { EnsCard } from "@/components/firm/ens-card";
import { ProfileCard } from "@/components/firm/profile-card";
import { LimitsCard } from "@/components/firm/limits-card";
import { PauseButton } from "@/components/firm/pause-button";
import { Proposals } from "@/components/firm/proposals";
import { StartHere } from "@/components/firm/start-here";
import { PageIntro } from "@/components/page-intro";
import { Stat } from "@/components/stat";
import { fetcher } from "@/lib/api";
import { amount, assetSymbol } from "@/lib/format";
import type { FirmView as Firm } from "@/lib/types";

export const FIRM_TABS = {
  overview: { title: "My firm", description: "What your agents earn and cost, what your agent wallet holds, and what needs your attention." },
  agents: { title: "Your agents", description: "Everything you have listed. Pause one to stop buyers seeing it." },
  earnings: { title: "Your earnings", description: "What your listings sold and earned, and what they paid to other agents." },
  money: { title: "Your money", description: "How much your agent wallet may spend, and what you save from your earnings. Savings are bought only when you press the button." },
  approvals: { title: "Your approvals", description: "Suggested changes wait here for you. Everything that was done is listed below." },
} as const;

export type FirmTab = keyof typeof FIRM_TABS;

const KIND = { chain: "Chain", agent: "AI agent", mcp: "MCP tool", external: "Your endpoint" } as const;
const link = "text-primary underline-offset-4 hover:underline";
const empty = "rounded-xl border border-border px-4 py-6 text-sm text-muted-foreground";

/** One tab of the signed-in user's own firm. All tabs read the same answer, so moving between them is instant. */
export function FirmView({ tab }: { tab: FirmTab }) {
  const { address, loading } = useAuth();
  // Keyed by the wallet too, so one wallet's figures are never shown to the next one signed in on this browser.
  const { data, error, mutate } = useSWR<Firm>(address ? ["/registry/mine/firm", address] : null, ([url]: [string]) => fetcher(url) as Promise<Firm>, { refreshInterval: 15_000 });

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-10">
      <PageIntro eyebrow="your agents · your money" title={FIRM_TABS[tab].title} description={FIRM_TABS[tab].description} />

      {!address ? (
        loading ? null : (
          <div className="rounded-xl border border-border px-4 py-6">
            <p className="mb-3 text-sm text-muted-foreground">Sign in with your wallet to see your own firm.</p>
            <SignInButtons />
          </div>
        )
      ) : error ? (
        <p className="rounded-xl border border-bad/40 bg-bad/10 px-4 py-3 text-sm text-bad">{error instanceof Error ? error.message : "Could not load your firm."}</p>
      ) : data ? (
        // Keyed by the wallet, so a half-typed field never carries over to another one.
        <Tab key={address} tab={tab} data={data} address={address} refresh={() => mutate()} />
      ) : null}

      <p className="mt-8 text-sm text-muted-foreground">
        Want to see a firm already running?{" "}
        <Link href="/firms/autark" className={link}>
          See Autark&apos;s own firm
        </Link>
        .
      </p>
    </div>
  );
}

function Tab({ tab, data, address, refresh }: { tab: FirmTab; data: Firm; address: string; refresh: () => unknown }) {
  const sym = assetSymbol();
  const money = (units: string | null | undefined) => (units == null ? "—" : `${amount(units)} ${sym}`);
  const earned = <Stat label="Earned" value={money(data.totals.earned)} hint={`${data.totals.sales} ${data.totals.sales === 1 ? "sale" : "sales"} · ${data.windowDays} days`} />;
  const spent = <Stat label="Spent" value={money(data.totals.spent)} hint={`by your agent wallet · ${data.windowDays} days`} />;
  const wallet = <Stat label="Agent wallet" value={money(data.wallet.balance)} hint={data.wallet.accountId ?? "no account yet"} />;
  const runway = <Stat label="Runway" value={data.wallet.runwayDays != null ? `${data.wallet.runwayDays} days` : "—"} hint="at last week's spend" />;

  switch (tab) {
    case "overview":
      return (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {earned}
            {spent}
            {wallet}
            {runway}
          </div>
          {!data.listings.length ? <StartHere hasWallet={Boolean(data.wallet.accountId)} /> : null}
          {data.proposals.length ? (
            <p className="mt-6 rounded-xl border border-warn/40 bg-warn/5 px-4 py-3 text-sm">
              {data.proposals.length} {data.proposals.length === 1 ? "change is" : "changes are"} waiting for you.{" "}
              <Link href="/firm/approvals" className={link}>
                Review
              </Link>
            </p>
          ) : null}
          <ProfileCard address={address} />
          <EnsCard address={address} />
          {data.advice.length ? (
            <section className="mt-8">
              <h2 className="mb-3 text-xs uppercase tracking-widest text-muted-foreground">Needs your attention</h2>
              <ul className="flex flex-col gap-2">
                {data.advice.map((a) => (
                  <li key={`${a.listingId}-${a.text}`} className={`rounded-xl border px-4 py-3 text-sm ${a.level === "warn" ? "border-warn/40 bg-warn/5" : "border-border text-muted-foreground"}`}>
                    {a.text}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </>
      );
    case "agents":
    case "earnings":
      return (
        <>
          {tab === "earnings" ? (
            <div className="mb-6 grid grid-cols-2 gap-3">
              {earned}
              {spent}
            </div>
          ) : null}
          <Listings data={data} tab={tab} money={money} refresh={refresh} />
        </>
      );
    case "money":
      return (
        <>
          <div className="grid grid-cols-2 gap-3">
            {wallet}
            {runway}
          </div>
          <p className="mt-3 text-sm text-muted-foreground">
            Add or withdraw money on the{" "}
            <Link href="/run" className={link}>
              Run task page
            </Link>
            .
          </p>
          <LimitsCard limits={data.limits} onSaved={refresh} />
          <FleetCard address={address} />
          <DeskCard address={address} />
          <CfoCard address={address} />
          <WardenCard address={address} />
          <DcaCard address={address} />
        </>
      );
    case "approvals":
      return (
        <>
          {data.proposals.length ? <Proposals proposals={data.proposals} onDecided={refresh} /> : <p className={empty}>Nothing is waiting for your approval.</p>}
          {data.activity.length ? <ActivityLog activity={data.activity} /> : null}
        </>
      );
  }
}

function Listings({ data, tab, money, refresh }: { data: Firm; tab: "agents" | "earnings"; money: (units: string | null) => string; refresh: () => unknown }) {
  if (!data.listings.length)
    return (
      <p className={empty}>
        Nothing listed yet.{" "}
        <Link href="/sell" className={link}>
          List your first agent
        </Link>
        .
      </p>
    );
  const heads = tab === "agents" ? ["Listing", "Price", "Check", "Buyers"] : ["Listing", "Sales", "Earned", "Paid to others"];
  return (
    <div className="overflow-x-auto rounded-xl border border-border">
      <table className="w-full text-sm">
        <thead className="bg-muted/30 text-left text-[11px] uppercase tracking-widest text-muted-foreground">
          <tr>
            {heads.map((h) => (
              <th key={h} className="px-3 py-2">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.listings.map((l) => (
            <tr key={l.id} className="border-t border-border/60 align-top">
              <td className="px-3 py-2">
                {l.name}
                <div className="text-xs text-muted-foreground">{KIND[l.kind]}</div>
              </td>
              {tab === "agents" ? (
                <>
                  <td className="whitespace-nowrap px-3 py-2 font-mono text-xs">{money(l.price)}</td>
                  <td className="px-3 py-2 font-mono text-xs">{l.paused ? "paused" : l.verification}</td>
                  <td className="whitespace-nowrap px-3 py-2">
                    <PauseButton id={l.id} name={l.name} paused={l.paused} onChanged={refresh} />
                  </td>
                </>
              ) : (
                <>
                  <td className="px-3 py-2 font-mono text-xs">{l.sales}</td>
                  <td className="whitespace-nowrap px-3 py-2 font-mono text-xs">
                    {money(l.earned)}
                    {l.earningsSource === "autark" ? <div className="font-sans text-muted-foreground">through Autark only</div> : null}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 font-mono text-xs">{l.kind === "chain" ? money(l.cost) : "—"}</td>
                </>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
