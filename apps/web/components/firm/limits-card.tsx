"use client";

import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { saveLimits } from "@/lib/api";
import { amount, assetSymbol, toUnits } from "@/lib/format";
import type { FirmView } from "@/lib/types";

/** Empty means "none"; anything that is not an amount is undefined, so it is never saved as "none" by mistake. */
const parse = (text: string): string | null | undefined => (text.trim() === "" ? null : (toUnits(text.trim()) ?? undefined));

export function LimitsCard({ limits, onSaved }: { limits: FirmView["limits"]; onSaved: () => unknown }) {
  const sym = assetSymbol();
  const shown = (units: string | null) => (units === null ? "" : amount(units));
  // null = untouched, so the field follows the saved value until the user types.
  const [daily, setDaily] = useState<string | null>(null);
  const [low, setLow] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save(e: FormEvent) {
    e.preventDefault();
    const dailyLimit = parse(daily ?? shown(limits.dailyLimit));
    const lowBalance = parse(low ?? shown(limits.lowBalance));
    if (dailyLimit === undefined || lowBalance === undefined) {
      toast.error(`Enter an amount in ${sym}, or leave the field empty`);
      return;
    }
    setBusy(true);
    try {
      await saveLimits({ dailyLimit, lowBalance });
      await onSaved();
      setDaily(null);
      setLow(null);
      toast.success("Limits saved");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mt-8">
      <h2 className="mb-3 text-xs uppercase tracking-widest text-muted-foreground">Your limits</h2>
      <form onSubmit={save} className="rounded-xl border border-border bg-card/40 px-4 py-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="text-sm">
            <label htmlFor="firm-daily">Most your agent wallet may spend in 24 hours ({sym})</label>
            <Input id="firm-daily" className="mt-1 font-mono" inputMode="decimal" placeholder="no limit of your own" value={daily ?? shown(limits.dailyLimit)} onChange={(e) => setDaily(e.target.value)} />
            <span className="mt-1 block text-xs text-muted-foreground">
              {amount(limits.spentToday)} {sym} spent in the last 24 hours. 0 stops all spending.
            </span>
          </div>
          <div className="text-sm">
            <label htmlFor="firm-low">Warn me when the wallet holds less than ({sym})</label>
            <Input id="firm-low" className="mt-1 font-mono" inputMode="decimal" placeholder="no warning" value={low ?? shown(limits.lowBalance)} onChange={(e) => setLow(e.target.value)} />
            <span className="mt-1 block text-xs text-muted-foreground">Shown on this page only; nothing is sent to you.</span>
          </div>
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <Button size="sm" type="submit" disabled={busy}>
            {busy ? "Saving…" : "Save limits"}
          </Button>
          <span className="text-xs text-muted-foreground">
            The platform also caps every wallet at {amount(limits.platform.limit)} {sym} per {limits.platform.windowMinutes} minutes.
          </span>
        </div>
      </form>
    </section>
  );
}
