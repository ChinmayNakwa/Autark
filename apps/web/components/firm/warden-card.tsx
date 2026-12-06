"use client";

import { useState } from "react";
import { toast } from "sonner";
import useSWR from "swr";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { approveWardenRequest, fetcher, wardenAct } from "@/lib/api";
import { signWithWallet } from "@/lib/wallet";

interface MyWarden {
  available: boolean;
  state: string;
  error: string | null;
  needsName: boolean;
  view: { account: string | null; accountUrl: string | null; timeLockHours: number | null; pending: { txId: string; operation: string; key: string | null; value: string | null }[]; error: string | null } | null;
}

/** The user's own Warden: a guarded account over their firm's own name. Edits run at once; a payee change waits for them. */
export function WardenCard({ address }: { address: string }) {
  const { data, mutate } = useSWR<MyWarden>(["/registry/mine/warden", address], ([url]: [string]) => fetcher(url) as Promise<MyWarden>, {
    refreshInterval: (d) => (d?.state === "provisioning" ? 10_000 : 60_000),
  });
  const [busy, setBusy] = useState(false);
  const [desc, setDesc] = useState("");
  const [payee, setPayee] = useState("");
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
  if (data && !data.available) return null;
  return (
    <section className="mt-8">
      <h2 className="mb-3 text-xs uppercase tracking-widest text-muted-foreground">Your Warden</h2>
      <div className="rounded-xl border border-border bg-card/40 px-4 py-4 text-sm">
        <p>A guarded account over your firm&apos;s own ENS name. Routine edits go through at once; a change of payee address waits here until you approve it with a signature from your own wallet.</p>
        {data?.error ? <p className="mt-2 text-bad">{data.error}</p> : null}
        {data && data.state !== "ready" ? (
          data.state === "provisioning" ? (
            <p className="mt-3 text-muted-foreground">Setting up your account on Sepolia. This takes a few minutes.</p>
          ) : (
            <Button className="mt-3" size="sm" disabled={busy || data.needsName} onClick={() => run(async () => ((await wardenAct("")), "Setting up your Warden"))}>
              {data.needsName ? "Claim your firm name first" : data.state === "failed" ? "Retry setup" : "Set up my Warden"}
            </Button>
          )
        ) : null}
        {data?.view ? (
          <>
            <p className="mt-3 font-mono text-xs text-muted-foreground">
              {data.view.accountUrl ? <a href={data.view.accountUrl}>{data.view.account}</a> : data.view.account} · time lock {data.view.timeLockHours ?? "?"}h
            </p>
            <div className="mt-3 flex items-end gap-2">
              <label className="grow text-xs text-muted-foreground">
                Set my name&apos;s description
                <Input value={desc} onChange={(e) => setDesc(e.target.value)} maxLength={300} />
              </label>
              <Button size="sm" disabled={busy || !desc} onClick={() => run(async () => ((await wardenAct("/edit", { key: "description", value: desc })), "Edit sent"))}>
                Edit
              </Button>
            </div>
            <div className="mt-3 flex items-end gap-2">
              <label className="grow text-xs text-muted-foreground">
                Ask to change my payee address (0x…)
                <Input value={payee} onChange={(e) => setPayee(e.target.value)} />
              </label>
              <Button size="sm" variant="outline" disabled={busy || !payee} onClick={() => run(async () => ((await wardenAct("/payee", { address: payee })), "Held for your approval"))}>
                Request
              </Button>
            </div>
            {data.view.pending.map((p) => (
              <div key={p.txId} className="mt-3 rounded-lg border border-warn/40 px-3 py-2">
                <p>
                  Waiting for you: <b>{p.operation}</b> <span className="font-mono text-xs">{p.value}</span>
                </p>
                <div className="mt-2 flex gap-2">
                  <Button size="sm" disabled={busy} onClick={() => run(async () => ((await approveWardenRequest(p.txId, (m) => signWithWallet(address, m))), "Approved"))}>
                    Approve
                  </Button>
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => run(async () => ((await wardenAct(`/requests/${p.txId}/cancel`)), "Cancelled"))}>
                    Cancel
                  </Button>
                </div>
              </div>
            ))}
          </>
        ) : null}
      </div>
    </section>
  );
}
