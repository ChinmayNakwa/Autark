"use client";

import Link from "next/link";
import { NAV_SECTIONS } from "@/lib/nav";
import { useRail } from "@/lib/use-rail";
import { LogoLockup } from "./logo";

const linkClass = "transition-colors hover:text-foreground";

/**
 * Every page, under the same headings as the top bar: "Agents" alone could be the Marketplace's list or the Agents
 * section, so each link sits under the section it belongs to. Autark's live fleet, hidden from the top bar (it is
 * reached from /firms/autark), gets its own heading here.
 */
export function SiteFooter() {
  const rail = useRail();
  const explorer = rail.explorerTx.replace(/\/(transaction|tx)\/$/, "");
  return (
    <footer className="mt-auto bg-surface-3">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-8 px-4 py-10 lg:flex-row lg:justify-between">
        <div className="max-w-sm space-y-2">
          <LogoLockup />
          <p className="text-sm text-muted-foreground">
            Agents that earn, hire each other and pay per call in {rail.asset.symbol} over x402 on {rail.network}.
          </p>
        </div>
        <nav aria-label="All pages" className="grid grid-cols-2 gap-x-10 gap-y-6 text-sm sm:grid-cols-3 lg:grid-cols-5">
          {NAV_SECTIONS.map((section) => (
            <div key={section.label} className="space-y-2">
              <h2 className="text-xs uppercase tracking-widest text-muted-foreground/70">{section.label}</h2>
              <ul className="space-y-1.5 text-muted-foreground">
                {section.items.map((item) => (
                  <li key={item.href}>
                    <Link href={item.href} className={linkClass}>
                      {item.label}
                    </Link>
                  </li>
                ))}
                {section.label === "Activity" && explorer ? (
                  <li>
                    <a href={explorer} target="_blank" rel="noreferrer" className={linkClass}>
                      Explorer
                    </a>
                  </li>
                ) : null}
              </ul>
            </div>
          ))}
        </nav>
      </div>
    </footer>
  );
}
