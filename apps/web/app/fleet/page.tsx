"use client";

import { ExternalLinkIcon } from "lucide-react";
import { PageIntro } from "@/components/page-intro";
import { Stat } from "@/components/stat";
import { FleetCard } from "@/components/fleet/fleet-card";
import { Skeleton } from "@/components/ui/skeleton";
import { useNow } from "@/lib/clock";
import { ago, clock, short, usdc } from "@/lib/format";
import { useFleet } from "@/lib/hooks";
import { useRail } from "@/lib/use-rail";

const etherscan = (address: string) => `https://sepolia.etherscan.io/address/${address}`;

export default function FleetPage() {
  const symbol = useRail().asset.symbol;
  const now = useNow(5000);
  const { data, error, isLoading } = useFleet();
  const members = data?.members ?? [];
  const healthy = members.filter((m) => m.problems.length === 0).length;
  const following = members.filter((m) => m.listing?.follows).length;
  const registered = members.filter((m) => m.registrations.some((r) => r.verified)).length;
  const paid = members.reduce((sum, m) => sum + BigInt(m.sales.paid), 0n);

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-10">
      <PageIntro
        eyebrow="ENS · Sepolia"
        title="Agent fleet"
        description={
          <>
            Our sellers each hold a name under <span className="font-mono text-foreground">{data?.parent ?? "autark.eth"}</span>.
            The name decides who gets paid: its records give the Hedera account, the price and the endpoint, the marketplace
            listing follows them, and every payment to a fleet member is checked against the name first. The account paid
            must have signed its own consent to the name (ENSIP-28), so a name pointed at an account that never agreed is
            not hired; each agent is also registered on Hedera in ERC-8004, and its name and registry entry point at each
            other (ENSIP-25).
          </>
        }
      />

      {error ? (
        <p className="rounded-xl border border-bad/40 bg-bad/10 px-4 py-3 text-sm text-bad">
          {error instanceof Error ? error.message : "Failed to load the fleet."}
        </p>
      ) : data && !data.enabled ? (
        <p className="rounded-xl border border-border bg-card/60 px-4 py-3 text-sm text-muted-foreground">
          ENS is not set up on this server: set ENS_PARENT_NAME and SEPOLIA_RPC in apps/api/.env, then run{" "}
          <span className="font-mono text-foreground">npm run ens:register -w @autark/api</span>.
        </p>
      ) : null}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        <Stat label="Names" value={members.length} hint={data?.parent ? `under ${data.parent}` : undefined} />
        <Stat label="Hireable" value={`${healthy}/${members.length}`} hint="records agree, payee consented" />
        <Stat label="Listings follow" value={`${following}/${members.length}`} hint="pay who the name says" />
        <Stat label="ERC-8004" value={`${registered}/${members.length}`} hint="registered on Hedera, verified" />
        <Stat className="col-span-2 sm:col-span-1" label="Paid to the fleet" value={`${usdc(paid.toString())} ${symbol}`} hint={`${data?.refusals.length ?? 0} refused by the ENS check`} />
      </div>

      {data ? (
        <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-1 font-mono text-[11px] text-muted-foreground">
          <span>
            read from Sepolia {data.readAt ? ago(data.readAt, now || Date.parse(data.readAt)) : "not yet"} · re-read every minute
          </span>
          {data.lastSync?.error ? <span className="text-bad">last read failed: {data.lastSync.error}</span> : null}
          {data.chain.resolver ? (
            <a href={etherscan(data.chain.resolver)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:text-foreground">
              resolver {short(data.chain.resolver)} <ExternalLinkIcon className="size-3" />
            </a>
          ) : null}
          <a href={etherscan(data.chain.universalResolver)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:text-foreground">
            read through the Universal Resolver <ExternalLinkIcon className="size-3" />
          </a>
        </div>
      ) : null}

      <section className="mt-6 grid min-h-[40svh] auto-rows-fr gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {isLoading && !data
          ? Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-80 rounded-xl" />)
          : members.map((m, i) => <FleetCard key={m.name} m={m} index={i} />)}
        {data?.enabled && !isLoading && members.length === 0 ? (
          <p className="text-sm text-muted-foreground">No names read yet: the first read runs when the API starts.</p>
        ) : null}
      </section>

      <section className="mt-10">
        <h2 className="text-2xl">Stopped by the ENS check</h2>
        <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
          Payments to a fleet member whose name did not match the listing at the moment of paying. Nothing was signed and no
          money moved.
        </p>
        {data?.refusals.length ? (
          <ul className="mt-4 divide-y divide-border rounded-xl border border-border">
            {data.refusals.map((r) => (
              <li key={r.id} className="flex flex-col gap-1 px-4 py-3 sm:flex-row sm:items-baseline sm:gap-4">
                <span className="shrink-0 font-mono text-[11px] text-muted-foreground">{clock(r.ts)}</span>
                <span className="shrink-0 font-mono text-xs">{r.serviceName}</span>
                <span className="min-w-0 text-xs text-bad">{r.reason.replace(/^ens: /, "")}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-4 rounded-xl border border-border bg-card/60 px-4 py-3 text-sm text-muted-foreground">
            None so far.
          </p>
        )}
      </section>
    </div>
  );
}
