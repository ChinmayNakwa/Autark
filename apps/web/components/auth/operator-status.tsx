"use client";

import { short } from "@/lib/format";
import { useAuth } from "./auth-provider";

/** On the pages about the platform's own fleet: its owners see their controls, everyone else is told it is an example. */
export function OperatorStatus() {
  const { address, operator, loading } = useAuth();
  if (loading) return null;
  return (
    <span className="text-xs text-muted-foreground" title={address ?? undefined}>
      {operator ? `Owner ${short(address!)}` : "Autark's own fleet, live. Not your data. View only."}
    </span>
  );
}
