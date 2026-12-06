"use client";

import { useState } from "react";
import { toast } from "sonner";
import useSWR from "swr";
import { Button } from "@/components/ui/button";
import { claimFirmEns, type FirmEns, fetcher, refreshFirmEns } from "@/lib/api";

/** The firm's own ENS name: Autark writes its records on Sepolia (and pays the gas) when it is claimed and when it is refreshed. */
export function EnsCard({ address }: { address: string }) {
  const { data, mutate } = useSWR<FirmEns>(["/registry/mine/ens", address], ([url]: [string]) => fetcher(url) as Promise<FirmEns>);
  const [busy, setBusy] = useState(false);
  if (!data?.enabled) return null;

  async function run(action: () => Promise<unknown>, done: string) {
    setBusy(true);
    try {
      await action();
      await mutate();
      toast.success(done);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mt-8">
      <h2 className="mb-3 text-xs uppercase tracking-widest text-muted-foreground">Your ENS name</h2>
      <div className="rounded-xl border border-border bg-card/40 px-4 py-4 text-sm">
        <p>
          <span className="font-mono text-foreground">{data.name ?? "Your ENS name"}</span>
          {data.claimed ? " resolves to your public page and your firm's status. Refresh it after your agents or books change." : data.name ? " can point at your public page. Claiming is free: Autark writes the records." : " is set once you pick a handle in your public page above."}
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          {data.claimed ? (
            <>
              <Button size="sm" disabled={busy} onClick={() => run(refreshFirmEns, "Records refreshed")}>
                Refresh records
              </Button>
              {data.claimTx ? (
                <a href={data.claimTx} target="_blank" rel="noreferrer" className="text-xs text-muted-foreground hover:text-foreground">
                  claim transaction
                </a>
              ) : null}
            </>
          ) : (
            <Button size="sm" disabled={busy || !data.canClaim} onClick={() => run(claimFirmEns, "Your ENS name is claimed")}>
              Claim my name
            </Button>
          )}
          {!data.claimed && !data.canClaim ? <span className="text-xs text-muted-foreground">Make your page public first.</span> : null}
        </div>
      </div>
    </section>
  );
}
