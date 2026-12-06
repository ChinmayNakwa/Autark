"use client";

import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import useSWR from "swr";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { fetcher, myCfoAct, saveMyCfo } from "@/lib/api";

interface Decision {
  id: number;
  ts: string;
  action: { kind: string; amount?: string };
  reason: string;
  status: string;
}
interface MyCfo {
  enabled: boolean;
  limits?: { maxMoveHbar: number; approveAboveHbar: number; gasReserveHbar: number };
  ceiling: { maxMoveHbar: number; approveAboveHbar: number; gasReserveHbar: number };
  accountId?: string;
  auto?: boolean;
  positions?: { liquidHbar: number; stakedHbar: number };
  policy?: { maxMoveHbar: number; approveAboveHbar: number; gasReserveHbar: number };
  decisions?: Decision[];
  pending?: Decision[];
}

const label = (d: Decision) => `${d.action.kind}${d.action.amount && d.action.amount !== "all" ? ` ${(Number(d.action.amount) / 1e8).toFixed(2)} HBAR` : ""}`;

/** The user's own CFO: it runs on their agent wallet with limits they set, and waits for them above their threshold. */
export function CfoCard({ address }: { address: string }) {
  const { data, mutate, error } = useSWR<MyCfo>(["/registry/mine/cfo", address], ([url]: [string]) => fetcher(url) as Promise<MyCfo>, { refreshInterval: 30_000 });
  const [busy, setBusy] = useState(false);
  const [f, setF] = useState<{ max?: string; approve?: string; reserve?: string }>({});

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
  const lim = data?.policy ?? data?.limits;
  const save = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await saveMyCfo({
        maxMoveHbar: Number(f.max ?? lim?.maxMoveHbar),
        approveAboveHbar: Number(f.approve ?? lim?.approveAboveHbar),
        gasReserveHbar: Number(f.reserve ?? lim?.gasReserveHbar),
      });
      setF({});
      return data?.enabled ? "CFO limits saved" : "Your CFO is on";
    });
  };

  return (
    <section className="mt-8">
      <h2 className="mb-3 text-xs uppercase tracking-widest text-muted-foreground">Your CFO</h2>
      <div className="rounded-xl border border-border bg-card/40 px-4 py-4 text-sm">
        <p>
          A treasury agent for your firm. It runs on your own agent wallet, never Autark&apos;s, and stays inside the limits below. A move above your approval level waits for you here.
        </p>
        {error ? <p className="mt-2 text-bad">{error instanceof Error ? error.message : "Could not load your CFO."}</p> : null}
        {data?.enabled && data.positions ? (
          <p className="mt-3 font-mono text-xs text-muted-foreground">
            {data.accountId} · {data.positions.liquidHbar.toFixed(2)} HBAR liquid · {data.positions.stakedHbar.toFixed(2)} HBAR staked
          </p>
        ) : null}
        <form onSubmit={save} className="mt-3 grid gap-3 sm:grid-cols-4">
          {(
            [
              ["max", "Largest move (HBAR)", lim?.maxMoveHbar, data?.ceiling.maxMoveHbar],
              ["approve", "Ask me above (HBAR)", lim?.approveAboveHbar, data?.ceiling.approveAboveHbar],
              ["reserve", "Keep for gas (HBAR)", lim?.gasReserveHbar, data?.ceiling.gasReserveHbar],
            ] as const
          ).map(([k, name, value, max]) => (
            <label key={k} className="text-xs text-muted-foreground">
              {name}
              <Input type="number" step="0.5" min="0.5" max={max} value={f[k] ?? String(value ?? "")} onChange={(e) => setF({ ...f, [k]: e.target.value })} />
            </label>
          ))}
          <div className="flex items-end">
            <Button type="submit" size="sm" disabled={busy}>
              {data?.enabled ? "Save limits" : "Turn on my CFO"}
            </Button>
          </div>
        </form>
        {data?.enabled ? (
          <div className="mt-3 flex flex-wrap gap-2">
            <Button size="sm" variant="outline" disabled={busy} onClick={() => run(async () => `Decision: ${(await myCfoAct("/tick")).status}`)}>
              Decide now
            </Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => run(async () => ((await saveMyCfo({ auto: !data.auto })), data.auto ? "Automatic decisions off" : "Decides every few minutes"))}>
              {data.auto ? "Turn off automatic" : "Decide automatically"}
            </Button>
          </div>
        ) : null}
        {data?.pending?.map((d) => (
          <div key={d.id} className="mt-3 rounded-lg border border-warn/40 px-3 py-2">
            <p>
              Waiting for you: <b>{label(d)}</b> <span className="text-muted-foreground">{d.reason}</span>
            </p>
            <div className="mt-2 flex gap-2">
              <Button size="sm" disabled={busy} onClick={() => run(async () => `Approved: ${(await myCfoAct(`/decisions/${d.id}/approve`)).status}`)}>
                Approve
              </Button>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => run(async () => ((await myCfoAct(`/decisions/${d.id}/reject`)), "Rejected"))}>
                Reject
              </Button>
            </div>
          </div>
        ))}
        {data?.decisions?.length ? (
          <ul className="mt-3 space-y-1 text-xs text-muted-foreground">
            {data.decisions.slice(0, 5).map((d) => (
              <li key={d.id}>
                #{d.id} {label(d)} — {d.status}: {d.reason.slice(0, 120)}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </section>
  );
}
