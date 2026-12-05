"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { decideProposal } from "@/lib/api";
import type { FirmView } from "@/lib/types";

export function Proposals({ proposals, onDecided }: { proposals: FirmView["proposals"]; onDecided: () => unknown }) {
  const [busy, setBusy] = useState<number | null>(null);

  async function decide(id: number, decision: "approve" | "reject") {
    setBusy(id);
    try {
      await decideProposal(id, decision);
      toast.success(decision === "approve" ? "Applied" : "Rejected");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      // Also after a failure: the list may have changed under the click.
      await onDecided();
      setBusy(null);
    }
  }

  return (
    <section className="mt-8">
      <h2 className="mb-3 text-xs uppercase tracking-widest text-muted-foreground">Waiting for your approval</h2>
      <ul className="flex flex-col gap-2">
        {proposals.map((p) => (
          <li key={p.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-primary/40 bg-card/40 px-4 py-3 text-sm">
            <span className="min-w-0 flex-1 basis-64">{p.summary}</span>
            <span className="flex gap-2">
              <Button size="sm" disabled={busy !== null} onClick={() => decide(p.id, "approve")}>
                {busy === p.id ? "Working…" : "Approve"}
              </Button>
              <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => decide(p.id, "reject")}>
                Reject
              </Button>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
