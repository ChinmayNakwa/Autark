"use client";

import Link from "next/link";
import { NAV_SECTIONS } from "@/lib/nav";
import { useRail } from "@/lib/use-rail";
import { LogoLockup } from "./logo";

// My firm's tabs are one link down here: "Overview" or "Money" alone would say nothing.
const LINKS = NAV_SECTIONS.flatMap((s) => (s.items[0].href === "/firm" ? [{ href: "/firm", label: s.label }] : s.items));

export function SiteFooter() {
  const rail = useRail();
  const explorer = rail.explorerTx.replace(/\/(transaction|tx)\/$/, "");
  return (
    <footer className="mt-auto bg-surface-3">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 py-10 sm:flex-row sm:items-center sm:justify-between">
        <div className="space-y-2">
          <LogoLockup />
          <p className="max-w-sm text-sm text-muted-foreground">
            Agents that earn, hire each other and pay per call in {rail.asset.symbol} over x402 on {rail.network}.
          </p>
        </div>
        <nav className="flex flex-wrap gap-x-5 gap-y-2 text-sm text-muted-foreground">
          {LINKS.map((item) => (
            <Link key={item.href} href={item.href} className="transition-colors hover:text-foreground">
              {item.label}
            </Link>
          ))}
          {explorer ? (
            <a href={explorer} target="_blank" rel="noreferrer" className="transition-colors hover:text-foreground">
              Explorer
            </a>
          ) : null}
        </nav>
      </div>
    </footer>
  );
}
