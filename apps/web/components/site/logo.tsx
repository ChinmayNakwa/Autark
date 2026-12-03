import { cn } from "@/lib/utils";

/** Autark mark: a ledger line under a rising bar, inside a rounded square. Our own drawing. */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden className={cn("size-6", className)}>
      <rect x="2.5" y="2.5" width="19" height="19" rx="5.5" />
      <path d="M7 16.5 11 8l3 5.5 3-4" />
      <path d="M7 19h10" opacity={0.55} />
    </svg>
  );
}

export function LogoLockup({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-2", className)}>
      <LogoMark className="size-5 text-foreground" />
      <span className="text-[17px] leading-none font-medium tracking-[-0.02em]">Autark</span>
    </span>
  );
}
