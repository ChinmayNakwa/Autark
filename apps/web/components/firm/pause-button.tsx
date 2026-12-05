"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { setListingPaused } from "@/lib/api";

export function PauseButton({ id, name, paused, onChanged }: { id: string; name: string; paused: boolean; onChanged: () => unknown }) {
  const [busy, setBusy] = useState(false);

  async function toggle() {
    setBusy(true);
    try {
      await setListingPaused(id, !paused);
      await onChanged();
      toast.success(paused ? `${name} is on sale again` : `${name} is paused`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex items-center gap-2">
      <Button size="sm" variant="outline" disabled={busy} onClick={toggle} aria-label={`${paused ? "Resume" : "Pause"} ${name}`}>
        {paused ? "Resume" : "Pause"}
      </Button>
      {paused ? <span className="text-xs text-warn">paused</span> : null}
    </div>
  );
}
