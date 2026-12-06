"use client";

import { useEffect } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { motion, useMotionValue } from "motion/react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { isActive, NAV_SECTIONS, sectionFor } from "@/lib/nav";
import { spring } from "@/lib/motion";
import { LogoLockup } from "./logo";
import { MobileMenu } from "./mobile-menu";
import { StatusChip } from "./status-chip";
import { WalletButton } from "@/components/auth/wallet-button";

/**
 * How far down the page the reader is, 0..1. Re-measured when the page grows
 * or shrinks too (live runs add content), and 0 when there is nothing to scroll.
 */
function useScrollProgress() {
  const progress = useMotionValue(0);
  useEffect(() => {
    const update = () => {
      const max = document.documentElement.scrollHeight - window.innerHeight;
      progress.set(max > 0 ? Math.min(1, Math.max(0, window.scrollY / max)) : 0);
    };
    update();
    window.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    const ro = new ResizeObserver(update);
    ro.observe(document.body);
    return () => {
      window.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
      ro.disconnect();
    };
  }, [progress]);
  return progress;
}

export function SiteHeader() {
  const pathname = usePathname();
  const scrollYProgress = useScrollProgress();
  const section = sectionFor(pathname);
  // A section with one page needs no second row.
  const tabs = section && section.items.length > 1 ? section.items : null;

  return (
    <header className="sticky top-0 z-50 bg-background/70 backdrop-blur-md">
      <div className="mx-auto flex h-16 w-full max-w-6xl items-center gap-4 px-4">
        <Link href="/" className="shrink-0 transition-opacity hover:opacity-80">
          <LogoLockup />
        </Link>

        <nav aria-label="Sections" className="mx-auto hidden items-center gap-1 md:flex">
          {NAV_SECTIONS.filter((s) => !s.hidden).map((s) => {
            const active = s === section;
            return (
              <Link
                key={s.label}
                href={s.items[0].href}
                aria-current={active ? (s.items.length === 1 ? "page" : "true") : undefined}
                className={cn(
                  "relative isolate rounded-lg px-3 py-1.5 text-[15px] transition-colors",
                  active ? "text-foreground" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {/* One pill that slides to whichever page is active. */}
                {active ? <motion.span layoutId="nav-pill" transition={spring.soft} className="absolute inset-0 -z-10 rounded-lg bg-hairline" /> : null}
                {s.label}
              </Link>
            );
          })}
        </nav>

        <div className="ml-auto flex items-center gap-2 md:ml-0">
          <StatusChip />
          <Button variant="outline" size="sm" asChild className="hidden sm:inline-flex">
            <Link href="/run">Try it</Link>
          </Button>
          <WalletButton />
          <MobileMenu />
        </div>
      </div>

      {tabs ? (
        <div className="hidden border-y border-hairline bg-surface-3/60 md:block">
          <nav aria-label={section?.label} className="mx-auto flex w-full max-w-6xl items-center gap-1 px-4">
            {tabs.map((item) => {
              const active = isActive(pathname, item.href, item.exact);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={active ? "page" : undefined}
                  className={cn("relative px-3 py-2 text-sm transition-colors", active ? "text-foreground" : "text-muted-foreground hover:text-foreground")}
                >
                  {item.label}
                  {/* An underline that slides between the section's pages. */}
                  {active ? (
                    <motion.span layoutId="nav-tab" transition={spring.soft} className="absolute inset-x-3 -bottom-px h-0.5 rounded-full bg-brand" />
                  ) : null}
                </Link>
              );
            })}
          </nav>
        </div>
      ) : (
        <div className="hidden border-b border-hairline md:block" />
      )}

      {/* Reading progress: a thin blue line along the header's bottom edge. */}
      <motion.div aria-hidden style={{ scaleX: scrollYProgress }} className="absolute inset-x-0 -bottom-px h-px origin-left bg-brand" />
    </header>
  );
}
