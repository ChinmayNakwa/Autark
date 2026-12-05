"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { useSWRConfig } from "swr";
import { PageIntro } from "@/components/page-intro";
import { Stat } from "@/components/stat";
import { StatusBadge } from "@/components/status-badge";
import { AddrLink } from "@/components/tx-link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useNow } from "@/lib/clock";
import { clock } from "@/lib/format";
import { useGovernance, useWarden } from "@/lib/hooks";
import type { GovernanceLogEntry, GovernanceProposal, GovernanceView, WardenView } from "@/lib/types";

const API = "/registry/governance";
const TOKEN_KEY = "autark-admin-token";

const KIND_LABEL: Record<GovernanceProposal["kind"], string> = { repoint: "Prune: repoint", retire: "Prune: drop", spawn: "Spawn" };
const SOURCE_LABEL: Record<GovernanceLogEntry["source"], string> = {
  proposal: "review",
  watcher: "status watcher",
  "payment check": "payment check",
  warden: "Bloxchain Warden",
};
const chainLink = (e: GovernanceLogEntry) => (e.chain === "sepolia" ? "Etherscan" : e.chain === "hedera" ? "HashScan" : "open");

/** "in 4 min" / "4 min ago" from an ISO time. */
function relative(iso: string | null, now: number): string {
  if (!iso || !now) return "—";
  const d = Math.round((Date.parse(iso) - now) / 60_000);
  if (d === 0) return "now";
  const span = Math.abs(d) >= 90 ? `${Math.round(Math.abs(d) / 60)} h` : `${Math.abs(d)} min`;
  return d > 0 ? `in ${span}` : `${span} ago`;
}

export default function GovernancePage() {
  const { data, error, isLoading } = useGovernance();
  const { mutate } = useSWRConfig();
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [filter, setFilter] = useState<"all" | "allowed" | "held" | "rejected">("all");
  const warden = useWarden();
  const now = useNow(15_000);

  useEffect(() => {
    try {
      setToken(sessionStorage.getItem(TOKEN_KEY) ?? "");
    } catch {
      // storage blocked: the token just is not remembered
    }
  }, []);

  const saveToken = (v: string) => {
    setToken(v);
    try {
      sessionStorage.setItem(TOKEN_KEY, v);
    } catch {
      // ignore
    }
  };

  async function admin(label: string, path: string, done: (j: any) => string) {
    if (!token) {
      toast.error("Enter the admin token first");
      return;
    }
    setBusy(label);
    try {
      const res = await fetch(`${API}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-admin-token": token },
        body: JSON.stringify({ by: "governance page" }),
      });
      const j = await res.json().catch(() => null);
      if (!res.ok) throw new Error(j?.error ?? `request failed (${res.status})`);
      toast.success(done(j));
      await Promise.all([mutate(API), mutate(`${API}/warden`)]);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  const run = data?.lastRun && "sellers" in data.lastRun ? data.lastRun : null;
  const runError = data?.lastRun && "error" in data.lastRun ? data.lastRun.error : null;
  const log = (data?.log ?? []).filter((e) => filter === "all" || e.verdict === filter);
  const allowed = data?.log.filter((e) => e.verdict === "allowed").length ?? 0;
  const rejected = data?.log.filter((e) => e.verdict === "rejected").length ?? 0;

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-10">
      <PageIntro
        eyebrow="our fleet · ensv2 · review before settle"
        title="Governance"
        description="The fleet grows and prunes itself on ENS, but never on its own say-so. Each seller publishes its own status from its wallet; an agent insolvent for a full period is proposed for replacement by another verified seller doing the same job, and a desk that keeps making money is proposed a child with its own funded account. Every proposal waits here for a person. Approving re-checks it against the chain before anything is written, and every write or refusal lands in the log below with its transaction."
      />

      {error ? (
        <p className="mb-6 rounded-xl border border-bad/40 bg-bad/10 px-4 py-3 text-sm text-bad">
          {error instanceof Error ? error.message : "Failed to load governance."}
        </p>
      ) : null}
      {runError ? <p className="mb-6 rounded-xl border border-warn/40 bg-warn/10 px-4 py-3 text-sm text-warn">Last pass failed: {runError}</p> : null}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Waiting for review" value={data ? String(data.pending.length) : "—"} hint="proposals" />
        <Stat label="Allowed" value={data ? String(allowed) : "—"} hint="writes on Sepolia / Hedera" />
        <Stat label="Rejected" value={data ? String(rejected) : "—"} hint="refused, cancelled or failed" />
        <Stat
          label="Loop"
          value={data ? (data.enabled ? "on" : "off") : "—"}
          hint={run ? `last pass ${relative(run.at, now)}` : data?.enabled ? "first pass soon" : "needs the ENS watcher"}
        />
      </div>

      <section className="mt-8">
        <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
          <h2 className="text-xs uppercase tracking-widest text-warn">Waiting for a person</h2>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              type="password"
              placeholder="admin token"
              value={token}
              onChange={(e) => saveToken(e.target.value)}
              className="h-8 w-40 font-mono text-xs"
              aria-label="Admin token"
            />
            <Button
              size="sm"
              variant="outline"
              disabled={busy !== null}
              onClick={() => admin("run", "/run", (j) => (j.filed?.length ? `Filed ${j.filed.length} proposal(s)` : "Checked: nothing new to propose"))}
            >
              {busy === "run" ? "Checking…" : "Check now"}
            </Button>
          </div>
        </div>
        {!isLoading && !data?.pending.length ? (
          <p className="rounded-xl border border-border px-4 py-6 text-sm text-muted-foreground">Nothing is waiting. Proposals appear here when an agent stays insolvent or the desk earns enough to spawn.</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {(data?.pending ?? []).map((p) => (
              <li key={p.id} className="rounded-xl border border-warn/40 bg-warn/5 px-4 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs text-muted-foreground">#{p.id}</span>
                    <span className="text-xs uppercase tracking-widest text-muted-foreground">{KIND_LABEL[p.kind]}</span>
                    <span className="text-sm">{p.summary}</span>
                  </div>
                  {p.status === "executing" ? (
                    <StatusBadge status="executing" />
                  ) : (
                    <div className="flex gap-2">
                      <Button size="sm" disabled={busy !== null} onClick={() => admin(`approve-${p.id}`, `/proposals/${p.id}/approve`, (j) => `#${p.id}: ${j.status}${j.error ? ` (${j.error})` : ""}`)}>
                        {busy === `approve-${p.id}` ? "Writing…" : "Approve"}
                      </Button>
                      <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => admin(`cancel-${p.id}`, `/proposals/${p.id}/cancel`, () => `#${p.id} cancelled`)}>
                        Cancel
                      </Button>
                    </div>
                  )}
                </div>
                <p className="mt-1 text-sm text-muted-foreground">{p.reason}</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  Expires {relative(p.expiresAt, now)}. Approving re-reads the name and the replacement first; if either changed, nothing is written.
                </p>
              </li>
            ))}
          </ul>
        )}
      </section>

      <Warden view={warden.data} loading={warden.isLoading} now={now} busy={busy} act={admin} />

      <section className="mt-8 grid gap-4 lg:grid-cols-2">
        <Watching run={run} now={now} />
        <SpawnCard run={run} settings={data?.settings} />
      </section>

      <section className="mt-8">
        <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
          <h2 className="text-xs uppercase tracking-widest text-muted-foreground">Allowed vs rejected</h2>
          <div className="flex gap-1">
            {(["all", "allowed", "held", "rejected"] as const).map((f) => (
              <Button key={f} size="sm" variant={filter === f ? "default" : "outline"} onClick={() => setFilter(f)}>
                {f}
              </Button>
            ))}
          </div>
        </div>
        {!isLoading && !log.length ? (
          <p className="rounded-xl border border-border px-4 py-6 text-sm text-muted-foreground">Nothing yet.</p>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-border">
            <table className="w-full text-sm">
              <thead className="bg-muted/30 text-left text-[11px] uppercase tracking-widest text-muted-foreground">
                <tr>
                  <th className="px-3 py-2">When</th>
                  <th className="px-3 py-2">Verdict</th>
                  <th className="px-3 py-2">Name</th>
                  <th className="px-3 py-2">Action</th>
                  <th className="px-3 py-2">By</th>
                  <th className="px-3 py-2">Proof</th>
                </tr>
              </thead>
              <tbody>
                {log.map((e, i) => (
                  <tr key={`${e.ts}-${i}`} className="border-t border-border/60 align-top">
                    <td className="whitespace-nowrap px-3 py-2 font-mono text-xs text-muted-foreground">{clock(e.ts)}</td>
                    <td className="px-3 py-2">
                      <StatusBadge status={e.verdict} />
                    </td>
                    <td className="px-3 py-2 font-mono text-xs">{e.name}</td>
                    <td className="px-3 py-2">
                      {e.action}
                      {e.reason ? <div className="text-xs text-muted-foreground">{e.reason}</div> : null}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-xs text-muted-foreground">
                      {SOURCE_LABEL[e.source]}
                      {e.proposalId ? ` #${e.proposalId}` : ""}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-xs">
                      {e.url ? (
                        <a href={e.url} target="_blank" rel="noreferrer" className="underline-offset-4 hover:underline">
                          {chainLink(e)} ↗
                        </a>
                      ) : (
                        <span className="text-muted-foreground">{e.verdict === "rejected" ? "nothing signed" : "—"}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <History proposals={data?.proposals ?? []} />
      <Accounts data={data} />
      {data ? <Rules s={data.settings} /> : null}
    </div>
  );
}

type Run = Extract<NonNullable<GovernanceView["lastRun"]>, { sellers: unknown }>;

const short = (a: string | null) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "—");

/** The Bloxchain Warden: who holds which role, the rules it enforces on-chain, and the requests held on it. */
function Warden({
  view,
  loading,
  now,
  busy,
  act,
}: {
  view?: WardenView;
  loading: boolean;
  now: number;
  busy: string | null;
  act: (label: string, path: string, done: (j: any) => string) => Promise<void>;
}) {
  return (
    <section className="mt-8">
      <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
        <h2 className="text-xs uppercase tracking-widest text-muted-foreground">Warden · Bloxchain governed account on Sepolia</h2>
        {view?.accountUrl ? (
          <a href={view.accountUrl} target="_blank" rel="noreferrer" className="font-mono text-xs underline-offset-4 hover:underline">
            {short(view.account)} ↗
          </a>
        ) : null}
      </div>
      {!view && loading ? (
        <p className="rounded-xl border border-border px-4 py-6 text-sm text-muted-foreground">Reading the account…</p>
      ) : !view?.enabled ? (
        <p className="rounded-xl border border-border px-4 py-6 text-sm text-muted-foreground">
          Not set up. Run <code className="font-mono">npm run warden:setup -w @autark/api</code>.
        </p>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="rounded-xl border border-border p-4">
            <p className="text-sm text-muted-foreground">
              The fleet's routine ENS records are edited through this account, not by a bare key. The agent key may edit{" "}
              {view.textKeys.map((k, i) => (
                <span key={k}>
                  {i ? " and " : ""}
                  <code className="font-mono text-xs">{k}</code>
                </span>
              ))}{" "}
              at once; a payee change it can only request, and it waits here for the owner.
            </p>
            <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
              <dt className="text-muted-foreground">owner (approves)</dt>
              <dd className="font-mono">{short(view.owner)}</dd>
              <dt className="text-muted-foreground">agent (requests)</dt>
              <dd className="font-mono">{short(view.agent)}</dd>
              <dt className="text-muted-foreground">broadcaster (submits)</dt>
              <dd className="font-mono">{short(view.broadcaster)}</dd>
              <dt className="text-muted-foreground">time lock</dt>
              <dd>{view.timeLockHours === null ? "—" : `${view.timeLockHours} h on the direct path; the owner's signed approval does not wait`}</dd>
            </dl>
            {view.error ? <p className="mt-3 text-xs text-warn">Could not read the account: {view.error}</p> : null}
          </div>
          <div className="overflow-x-auto rounded-xl border border-border">
            <table className="w-full text-sm">
              <thead className="bg-muted/30 text-left text-[11px] uppercase tracking-widest text-muted-foreground">
                <tr>
                  <th className="px-3 py-2">Attempt</th>
                  <th className="px-3 py-2">Outcome</th>
                </tr>
              </thead>
              <tbody>
                {view.rules.map((r) => (
                  <tr key={r.action} className="border-t border-border/60 align-top">
                    <td className="px-3 py-2">
                      {r.action}
                      <div className="text-xs text-muted-foreground">{r.enforcedBy}</div>
                    </td>
                    <td className="px-3 py-2">
                      <StatusBadge status={r.outcome} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {view?.enabled ? (
        <div className="mt-4">
          <h3 className="mb-2 text-xs uppercase tracking-widest text-warn">Held on-chain</h3>
          {!view.pending.length ? (
            <p className="rounded-xl border border-border px-4 py-4 text-sm text-muted-foreground">No request is held on the account.</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {view.pending.map((p) => (
                <li key={p.txId} className="rounded-xl border border-warn/40 bg-warn/5 px-4 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs text-muted-foreground">record #{p.txId}</span>
                      <span className="text-xs uppercase tracking-widest text-muted-foreground">{p.operation}</span>
                      <span className="font-mono text-sm">{p.name ?? "?"}</span>
                      <span className="text-sm">
                        → <span className="font-mono">{p.value ?? "?"}</span>
                      </span>
                    </div>
                    <div className="flex gap-2">
                      <Button size="sm" disabled={busy !== null} onClick={() => act(`w-approve-${p.txId}`, `/warden/${p.txId}/approve`, (j) => `Record #${p.txId}: ${j.status ?? "approved"}`)}>
                        {busy === `w-approve-${p.txId}` ? "Signing…" : "Approve"}
                      </Button>
                      <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => act(`w-cancel-${p.txId}`, `/warden/${p.txId}/cancel`, () => `Record #${p.txId} cancelled on-chain`)}>
                        {busy === `w-cancel-${p.txId}` ? "Signing…" : "Cancel"}
                      </Button>
                    </div>
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Requested by the agent key {short(p.requester)}
                    {p.requestedUrl ? (
                      <>
                        {" "}
                        (
                        <a href={p.requestedUrl} target="_blank" rel="noreferrer" className="underline-offset-4 hover:underline">
                          Etherscan ↗
                        </a>
                        )
                      </>
                    ) : null}
                    . The direct path could approve it {relative(p.releaseTime, now)}; approving here signs as the owner and runs it now, cancelling ends it on-chain.
                  </p>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </section>
  );
}

function Watching({ run, now }: { run: Run | null; now: number }) {
  return (
    <div className="rounded-xl border border-border bg-card/40 px-4 py-3">
      <div className="text-xs uppercase tracking-widest text-muted-foreground">Prune: sellers' own status</div>
      <ul className="mt-2 flex flex-col gap-1 text-sm">
        {(run?.sellers ?? []).map((s) => {
          const w = run?.watching.find((x) => x.name === s.name);
          return (
            <li key={s.name} className="flex flex-wrap items-center justify-between gap-2 border-b border-border/40 py-1 last:border-0">
              <span className="font-mono text-xs">{s.name}</span>
              <span className="flex items-center gap-2 text-xs text-muted-foreground">
                {s.error ? <span className="text-bad">{s.error}</span> : <span className="font-mono">{s.balanceDisplay}</span>}
                {s.status ? <StatusBadge status={s.status} /> : null}
              </span>
              {w ? (
                <span className="w-full text-xs text-warn">
                  {w.note}
                  {w.dueAt ? ` (${relative(w.dueAt, now)})` : ""}
                  {w.replacement ? ` · replacement: ${w.replacement}` : " · no replacement: the name would be dropped"}
                </span>
              ) : null}
            </li>
          );
        })}
        {run?.watching
          .filter((w) => !run.sellers.some((s) => s.name === w.name))
          .map((w) => (
            <li key={w.name} className="text-xs text-warn">
              <span className="font-mono">{w.name}</span>: {w.note}
              {w.dueAt ? ` (${relative(w.dueAt, now)})` : ""}
            </li>
          ))}
        {!run ? <li className="text-xs text-muted-foreground">No pass yet.</li> : null}
      </ul>
    </div>
  );
}

function SpawnCard({ run, settings }: { run: Run | null; settings?: GovernanceView["settings"] }) {
  const s = run?.spawn;
  return (
    <div className="rounded-xl border border-border bg-card/40 px-4 py-3">
      <div className="text-xs uppercase tracking-widest text-muted-foreground">Spawn: the desk's progress</div>
      {s ? (
        <div className="mt-2 grid grid-cols-3 gap-2 text-sm">
          <div>
            <div className="text-[11px] uppercase tracking-widest text-muted-foreground">Paid jobs</div>
            <div className="font-mono">
              {s.jobs} / {s.needJobs}
            </div>
          </div>
          <div>
            <div className="text-[11px] uppercase tracking-widest text-muted-foreground">Desk float</div>
            <div className="font-mono">{s.deskBalanceDisplay ?? "—"}</div>
            <div className="text-[11px] text-muted-foreground">needs {s.needBalanceDisplay}</div>
          </div>
          <div>
            <div className="text-[11px] uppercase tracking-widest text-muted-foreground">Children</div>
            <div className="font-mono">
              {s.children} / {s.maxChildren}
            </div>
            <div className="text-[11px] text-muted-foreground">next: {s.nextLabel}</div>
          </div>
        </div>
      ) : (
        <p className="mt-2 text-xs text-muted-foreground">No pass yet.</p>
      )}
      {s?.note ? <p className="mt-2 text-xs text-muted-foreground">{s.note}</p> : null}
      {settings ? (
        <p className="mt-1 text-xs text-muted-foreground">
          A child gets {settings.spawnSeed} from the desk's profit, its own Hedera account, its own books on HCS and its own ENS name.
        </p>
      ) : null}
    </div>
  );
}

function History({ proposals }: { proposals: GovernanceProposal[] }) {
  const done = proposals.filter((p) => p.status !== "pending" && p.status !== "executing");
  if (!done.length) return null;
  return (
    <section className="mt-8">
      <h2 className="mb-3 text-xs uppercase tracking-widest text-muted-foreground">Decided proposals</h2>
      <ul className="flex flex-col gap-2">
        {done.map((p) => (
          <li key={p.id} className="rounded-xl border border-border bg-card/40 px-4 py-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-xs text-muted-foreground">
                  #{p.id} · {clock(p.ts)}
                </span>
                <span className="text-xs uppercase tracking-widest text-muted-foreground">{KIND_LABEL[p.kind]}</span>
                <span className="text-sm">{p.summary}</span>
              </div>
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                {p.decidedBy ? <span>by {p.decidedBy}</span> : null}
                <StatusBadge status={p.status} />
              </div>
            </div>
            {p.error ? <p className="mt-1 text-xs text-bad">{p.error}</p> : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

function Accounts({ data }: { data?: GovernanceView }) {
  if (!data?.children.length) return null;
  return (
    <section className="mt-8">
      <h2 className="mb-3 text-xs uppercase tracking-widest text-muted-foreground">Accounts the fleet created</h2>
      <div className="grid gap-3 md:grid-cols-2">
        {data.children.map((a) => (
          <div key={a.serviceId} className="rounded-xl border border-border bg-card/40 px-4 py-3 text-sm">
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono">{a.name ?? a.serviceId}</span>
              <span className="text-xs uppercase tracking-widest text-muted-foreground">{a.kind === "child" ? `child of ${a.parent}` : "standby"}</span>
            </div>
            <div className="mt-1 text-xs text-muted-foreground">
              <AddrLink address={a.accountId} /> · created {clock(a.createdAt)}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

function Rules({ s }: { s: GovernanceView["settings"] }) {
  const rows: [string, string][] = [
    ["A seller is insolvent below", s.sellerFloor],
    ["Propose a prune after", `${s.pruneAfterMin} min insolvent`],
    ["Propose a spawn after", `${s.spawnAfterJobs} paid desk jobs`],
    ["Seed for a child", s.spawnSeed],
    ["The desk keeps at least", s.spawnReserve],
    ["Most spawned desks", String(s.spawnMax)],
    ["A proposal expires after", `${s.proposalTtlHours} h`],
    ["Who writes ENS", "the fleet's admin key, only after approval"],
  ];
  return (
    <section className="mt-8">
      <h2 className="mb-3 text-xs uppercase tracking-widest text-muted-foreground">Rules the code enforces</h2>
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
