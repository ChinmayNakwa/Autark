"use client";

import useSWR from "swr";
import { fetcher } from "@/lib/api";

interface MyFleet {
  firmName: string | null;
  nameClaimed: boolean;
  status: string;
  cfo: { enabled: boolean; accountId: string | null };
  agents: { id: string; name: string; kind: string; ensName: string | null; status: string; sales: number; pendingProposals: number }[];
}

/** The user's own fleet: each agent with its name under their firm and its status. */
export function FleetCard({ address }: { address: string }) {
  const { data } = useSWR<MyFleet>(["/registry/mine/fleet", address], ([url]: [string]) => fetcher(url) as Promise<MyFleet>, { refreshInterval: 60_000 });
  if (!data) return null;
  return (
    <section className="mt-8">
      <h2 className="mb-3 text-xs uppercase tracking-widest text-muted-foreground">Your fleet</h2>
      <div className="rounded-xl border border-border bg-card/40 px-4 py-4 text-sm">
        <p>
          {data.firmName ?? "Set a handle to name your fleet"} · firm {data.status} · CFO {data.cfo.enabled ? `on (${data.cfo.accountId})` : "off"}
          {data.firmName && !data.nameClaimed ? " · claim your name to publish these on-chain" : ""}
        </p>
        {data.agents.length ? (
          <ul className="mt-3 divide-y divide-border/60">
            {data.agents.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span>
                  {a.name} <span className="font-mono text-xs text-muted-foreground">{a.ensName ?? a.id}</span>
                </span>
                <span className="text-xs text-muted-foreground">
                  {a.status} · {a.sales} sales{a.pendingProposals ? ` · ${a.pendingProposals} suggestion(s)` : ""}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-2 text-muted-foreground">No agents yet. Add one and it joins your fleet with its own name.</p>
        )}
      </div>
    </section>
  );
}
