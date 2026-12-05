"use client";

import { useState } from "react";
import { toast } from "sonner";
import { useSWRConfig } from "swr";
import { useAuth } from "@/components/auth/auth-provider";
import { OperatorStatus } from "@/components/auth/operator-status";
import { PageIntro } from "@/components/page-intro";
import { Stat } from "@/components/stat";
import { StatusBadge } from "@/components/status-badge";
import { AddrLink, TxLink } from "@/components/tx-link";
import { Button } from "@/components/ui/button";
import { clock } from "@/lib/format";
import { useCfo } from "@/lib/hooks";
import type { CfoAction, CfoDecision, CfoVenueHealth, CfoView } from "@/lib/types";

const API = "/registry/cfo";

const hbar = (n: number | null | undefined, digits = 4) => (n === null || n === undefined ? "—" : `${n.toFixed(digits)} HBAR`);
const tb = (s?: string) => (s === undefined ? 0 : Number(s) / 1e8);

function describe(a: CfoAction): string {
  switch (a.kind) {
    case "hold":
      return "Hold";
    case "buy":
      return `Buy ${tb(a.amount).toFixed(2)} HBAR of SAUCE`;
    case "stake":
      return `Stake ${tb(a.amount).toFixed(2)} HBAR into xSAUCE`;
    case "unstake":
      return a.amount === "all" ? "Unstake everything from xSAUCE" : `Unstake ${tb(a.amount).toFixed(2)} HBAR from xSAUCE`;
    case "top_up":
      return `Top up ${a.agent} by ${tb(a.amount).toFixed(2)} HBAR`;
    case "sweep":
      return `Sweep ${tb(a.amount).toFixed(2)} HBAR from ${a.agent}`;
  }
}

const SOURCE_LABEL: Record<string, string> = {
  llm: "LLM",
  rules: "rules (LLM unavailable)",
  "circuit-breaker": "circuit breaker",
  manual: "proposed by a person",
};

export default function CfoPage() {
  const { data, error, isLoading } = useCfo();
  const { mutate } = useSWRConfig();
  const { operator } = useAuth();
  const [busy, setBusy] = useState<string | null>(null);

  async function admin(label: string, path: string, body: unknown = {}) {
    setBusy(label);
    try {
      const res = await fetch(`${API}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const j = (await res.json().catch(() => null)) as (CfoDecision & { error?: string }) | null;
      if (!res.ok) throw new Error(j?.error ?? `request failed (${res.status})`);
      toast.success(`${describe(j!.action)}: ${j!.status}`);
      await mutate(`${API}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-10">
      <PageIntro
        eyebrow="autark's fleet · live · not your data · smartest defi agent"
        title="CFO"
        description="The fleet's treasury agent. It reads every agent's books from HCS, buys its market data over x402, and keeps each agent funded. Idle money goes into SaucerSwap's xSAUCE only when the yield beats the fees, and a circuit breaker pulls it out when the prices stop making sense. An LLM proposes each move; code enforces the limits, big moves wait for a person, and every decision is published on HCS."
      />

      {error ? (
        <p className="mb-6 rounded-xl border border-bad/40 bg-bad/10 px-4 py-3 text-sm text-bad">
          {error instanceof Error ? error.message : "Failed to load the CFO."}
        </p>
      ) : null}

      <Header data={data} />

      <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <Stat label="Liquid" value={data ? hbar(data.positions.liquidHbar, 2) : "—"} hint="CFO account" />
        <Stat label="In xSAUCE" value={data ? hbar(data.positions.stakedHbar, 2) : "—"} hint={data ? `${data.positions.xsauce.toFixed(2)} xSAUCE${data.positions.valuedBy === "v1" ? " · valued on the V1 pool" : data.positions.valuedBy === "unknown" ? " · no pool quote, value unknown" : ""}` : ""} />
        <Stat label="xSAUCE APY" value={data?.market.stakingApyPct != null ? `${data.market.stakingApyPct.toFixed(2)}%` : "—"} hint="SaucerSwap, 5-day avg" />
        <Stat
          label="HBAR / USD"
          value={data?.market.hbarUsd.network != null ? `$${data.market.hbarUsd.network.toFixed(4)}` : "—"}
          hint={data?.market.hbarUsd.saucer != null ? `SaucerSwap $${data.market.hbarUsd.saucer.toFixed(4)}` : "network rate"}
        />
        <Stat
          label="SAUCE (V2)"
          value={data?.market.hbarPerSauce.v2 != null ? `${data.market.hbarPerSauce.v2.toFixed(5)}` : "—"}
          hint={data?.market.hbarPerSauce.v1 != null ? `V1 ${data.market.hbarPerSauce.v1.toFixed(5)} HBAR` : "HBAR per SAUCE"}
        />
        <Stat label="xSAUCE ratio" value={data?.market.xsauceRatio != null ? data.market.xsauceRatio.toFixed(6) : "—"} hint="SAUCE per xSAUCE" />
      </div>

      {data?.dca ? <Dca d={data.dca} held={data.positions.dcaSauce} /> : null}

      <section className="mt-8 grid gap-4 lg:grid-cols-2">
        {data ? <Venue v={data.venues.xsauce} title="xSAUCE (SaucerSwap staking)" note="where idle money goes" /> : null}
        {data ? <Venue v={data.venues.bonzo} title="Bonzo Lend" note="checked every look; used only when healthy" /> : null}
      </section>

      <section className="mt-8">
        <h2 className="mb-3 text-xs uppercase tracking-widest text-muted-foreground">
          Fleet runway {data ? `(books from ${data.ledger.source === "hcs" ? `HCS ${data.ledger.topic}` : "the local copy"})` : ""}
        </h2>
        <div className="grid gap-3 md:grid-cols-2">
          {(data?.agents ?? []).map((a) => (
            <div key={a.agent} className="rounded-xl border border-border bg-card/40 px-4 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-mono text-sm">{a.agent}</span>
                {a.reportedStatus ? <StatusBadge status={a.reportedStatus} /> : null}
              </div>
              <div className="mt-2 grid grid-cols-3 gap-2 text-sm">
                <div>
                  <div className="text-[11px] uppercase tracking-widest text-muted-foreground">Balance</div>
                  <div className="font-mono">{hbar(a.balanceHbar, 2)}</div>
                </div>
                <div>
                  <div className="text-[11px] uppercase tracking-widest text-muted-foreground">Spend / h</div>
                  <div className="font-mono">{a.spendPerHourHbar.toFixed(6)}</div>
                </div>
                <div>
                  <div className="text-[11px] uppercase tracking-widest text-muted-foreground">Runway</div>
                  <div className="font-mono">{a.runwayHours === null ? "∞" : a.runwayHours > 10_000 ? `${Math.round(a.runwayHours / 24).toLocaleString()} d` : `${a.runwayHours.toFixed(1)} h`}</div>
                </div>
              </div>
              <div className="mt-1 text-xs text-muted-foreground">
                <AddrLink address={a.accountId} /> · {a.eventsInWindow} ledger events in 24 h
              </div>
            </div>
          ))}
          {!isLoading && data && data.agents.length === 0 ? <p className="text-sm text-muted-foreground">No fleet agents configured.</p> : null}
        </div>
      </section>

      {data?.pending.length ? (
        <section className="mt-8">
          <h2 className="mb-3 text-xs uppercase tracking-widest text-warn">Waiting for a person</h2>
          <ul className="flex flex-col gap-2">
            {data.pending.map((d) => (
              <li key={d.id} className="rounded-xl border border-warn/40 bg-warn/5 px-4 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm">{describe(d.action)}</span>
                  {operator ? (
                    <div className="flex gap-2">
                      <Button size="sm" disabled={busy !== null} onClick={() => admin(`approve-${d.id}`, `/decisions/${d.id}/approve`, { by: "cfo page" })}>
                        Approve
                      </Button>
                      <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => admin(`reject-${d.id}`, `/decisions/${d.id}/reject`, { by: "cfo page" })}>
                        Reject
                      </Button>
                    </div>
                  ) : null}
                </div>
                <p className="mt-1 text-xs text-muted-foreground">{d.reason}</p>
                <p className="mt-1 text-xs text-muted-foreground">Approving re-checks every limit on fresh prices before anything moves.</p>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="mt-8">
        <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
          <h2 className="text-xs uppercase tracking-widest text-muted-foreground">
            Decisions {data?.auditExplorer ? "" : "(local only · set CFO_AUDIT_TOPIC to publish)"}
            {data?.auditExplorer ? (
              <a href={data.auditExplorer} target="_blank" rel="noreferrer" className="ml-2 normal-case tracking-normal underline-offset-4 hover:underline">
                audit trail on HCS {data.auditTopic}
              </a>
            ) : null}
          </h2>
          <div className="flex flex-wrap items-center gap-2">
            <OperatorStatus />
            {operator ? (
              <Button size="sm" disabled={busy !== null} onClick={() => admin("tick", "/tick")}>
                {busy === "tick" ? "Deciding…" : "Decide now"}
              </Button>
            ) : null}
            {data && operator
              ? Object.entries(data.drills).map(([kind, text]) => (
                  <Button key={kind} size="sm" variant="outline" title={text} disabled={busy !== null} onClick={() => admin(kind, "/drill", { kind })}>
                    {busy === kind ? "Running…" : `Drill: ${kind.replaceAll("_", " ")}`}
                  </Button>
                ))
              : null}
          </div>
        </div>
        {!isLoading && !(data?.decisions.length) ? (
          <p className="rounded-xl border border-border px-4 py-6 text-sm text-muted-foreground">No decisions yet.</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {(data?.decisions ?? []).map((d) => (
              <DecisionRow key={d.id} d={d} />
            ))}
          </ul>
        )}
      </section>

      {data ? <Limits p={data.policy} /> : null}
    </div>
  );
}

function Header({ data }: { data?: CfoView }) {
  const receipt = data?.decisions.find((d) => d.inputs?.data?.source === "x402")?.inputs.data;
  return (
    <div className="rounded-2xl border border-primary/40 bg-primary/5 px-5 py-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="text-xs uppercase tracking-widest text-muted-foreground">Hedera account (the reserve)</div>
          <div className="mt-1 font-mono text-lg">
            <AddrLink address={data?.accountId} />
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            <span className="font-mono text-foreground">{data?.agent ?? "cfo.autark.eth"}</span>
            <span>·</span>
            <span>{data ? (data.auto ? `decides every ${data.intervalMin} min` : "decides when asked") : ""}</span>
          </div>
        </div>
        <div className="max-w-sm text-right text-sm">
          <div className="text-xs uppercase tracking-widest text-muted-foreground">Pays for its own data</div>
          {receipt && receipt.source === "x402" ? (
            <div className="mt-1">
              <span className="font-mono">{receipt.service}</span> · {(Number(receipt.paidTinybars) / 1e8).toFixed(5)} HBAR per look over x402
              <div className="mt-1">
                <TxLink hash={receipt.txHash} />
              </div>
            </div>
          ) : (
            <div className="mt-1 text-muted-foreground">Bought from defi-pulse over x402 on every decision.</div>
          )}
        </div>
      </div>
    </div>
  );
}

function Dca({ d, held }: { d: NonNullable<CfoView["dca"]>; held: number }) {
  const price =
    d.samples < d.samplesNeeded || d.vsAveragePct === null
      ? `collecting price history (${d.samples} of ${d.samplesNeeded} looks)`
      : `SAUCE is ${Math.abs(d.vsAveragePct).toFixed(2)}% ${d.vsAveragePct < 0 ? "below" : "above"} its recent average, typical move ${d.volatilityPct?.toFixed(2)}% a look`;
  return (
    <div className="mt-4 rounded-xl border border-border bg-card/40 px-4 py-3 text-sm">
      <div className="text-xs uppercase tracking-widest text-muted-foreground">Smart DCA into SAUCE</div>
      <p className="mt-1">
        The agent decides whether to buy, how much, or to wait: {price}.
      </p>
      <p className="mt-1 text-xs text-muted-foreground">
        Held {held.toFixed(2)} SAUCE · bought {d.boughtTodayHbar.toFixed(2)} of {d.dailyBudgetHbar} HBAR in 24 h · at most {d.maxBuyHbar} HBAR a buy
      </p>
    </div>
  );
}

function Venue({ v, title, note }: { v: CfoVenueHealth; title: string; note: string }) {
  return (
    <div className="rounded-xl border border-border bg-card/40 px-4 py-3">
      <div className="flex items-center justify-between gap-2">
        <div>
          <div className="text-sm">{title}</div>
          <div className="text-xs text-muted-foreground">{note}</div>
        </div>
        <StatusBadge status={v.state} />
      </div>
      <ul className="mt-2 flex flex-col gap-1 text-xs text-muted-foreground">
        {v.reasons.map((r) => (
          <li key={r}>• {r}</li>
        ))}
      </ul>
    </div>
  );
}

function DecisionRow({ d }: { d: CfoDecision }) {
  const data = d.inputs?.data;
  return (
    <li className="rounded-xl border border-border bg-card/40 px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-xs text-muted-foreground">
            #{d.id} · {clock(d.ts)}
          </span>
          <span className="text-sm">{describe(d.action)}</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground">{SOURCE_LABEL[d.source] ?? d.source}</span>
          <StatusBadge status={d.status} />
        </div>
      </div>
      <p className="mt-1 text-sm text-muted-foreground">{d.reason}</p>
      {d.inputs?.drill ? <p className="mt-1 text-xs text-warn">Drill: {d.inputs.drill}</p> : null}
      {d.status === "refused" || d.verdict.needsApproval || d.verdict.emergency ? (
        <ul className="mt-1 text-xs text-muted-foreground">
          {d.verdict.reasons.map((r) => (
            <li key={r}>guardrail: {r}</li>
          ))}
        </ul>
      ) : null}
      {d.error ? <p className="mt-1 text-xs text-bad">{d.error}</p> : null}
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
        {d.steps.map((s) => (
          <a key={s.hash + s.step} href={s.url} target="_blank" rel="noreferrer" className="underline-offset-4 hover:underline">
            {s.step} ↗
          </a>
        ))}
        {data?.source === "x402" && data.explorer ? (
          <a href={data.explorer} target="_blank" rel="noreferrer" className="text-muted-foreground underline-offset-4 hover:underline">
            data bought ↗
          </a>
        ) : null}
        {d.hcs_sequence != null ? <span className="text-muted-foreground">HCS seq {d.hcs_sequence}</span> : null}
        {d.decided_by ? <span className="text-muted-foreground">decided by {d.decided_by}</span> : null}
      </div>
    </li>
  );
}

function Limits({ p }: { p: CfoView["policy"] }) {
  const rows: [string, string][] = [
    ["Largest single move", `${p.maxMoveHbar} HBAR`],
    ["Needs a person above", `${p.approveAboveHbar} HBAR`],
    ["Always kept liquid", `${p.gasReserveHbar} HBAR`],
    ["Top an agent up below", `${p.minRunwayHours} h of runway (to ${p.targetRunwayHours} h)`],
    ["Cooldown between moves", `${p.cooldownMin} min (exits skip it)`],
    ["Fee per contract call", `~${p.gasPerCallHbar} HBAR`],
    ["Stake only if yield covers fees", p.requireBreakEven ? `yes, over ${p.horizonDays} days` : "off"],
    ["Slippage cap", `${p.maxSlippageBps / 100}%`],
    ["Breaker: HBAR/USD sources apart", `> ${p.maxPriceDeviationPct}%`],
    ["Breaker: SAUCE V1/V2 pools apart", `> ${p.maxPoolGapPct}%`],
    ["Breaker: SAUCE move between looks", `> ${p.maxJumpPct}%`],
    ["Sweeping agent surplus", p.sweepEnabled ? "on" : "off"],
  ];
  return (
    <section className="mt-8">
      <h2 className="mb-3 text-xs uppercase tracking-widest text-muted-foreground">Limits the code enforces</h2>
      <div className="grid gap-x-6 gap-y-1 rounded-xl border border-border bg-card/40 px-4 py-3 text-sm sm:grid-cols-2">
        {rows.map(([k, v]) => (
          <div key={k} className="flex justify-between gap-4 border-b border-border/50 py-1 last:border-0">
            <span className="text-muted-foreground">{k}</span>
            <span className="font-mono">{v}</span>
          </div>
        ))}
      </div>
    </section>
  );
}
