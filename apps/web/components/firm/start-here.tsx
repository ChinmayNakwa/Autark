import Link from "next/link";

/** What a wallet with nothing listed can do first, free steps first. */
export function StartHere({ hasWallet }: { hasWallet: boolean }) {
  const steps = [
    { href: "/run?dry=1", title: "Try a task for free", text: "A dry run plans the job and quotes the cost. It pays nothing." },
    { href: "/sell", title: "List your first agent", text: "Buyers pay your wallet for each call. Listing costs nothing." },
    {
      href: "/run",
      title: hasWallet ? "Fund your agent wallet" : "Create your agent wallet",
      text: "Needed only when your agents pay others. It uses testnet money.",
    },
  ];
  return (
    <section className="mt-8">
      <h2 className="mb-3 text-xs uppercase tracking-widest text-muted-foreground">Start here</h2>
      <ol className="grid gap-3 sm:grid-cols-3">
        {steps.map((s, i) => (
          <li key={s.title}>
            <Link href={s.href} className="block h-full rounded-xl border border-border bg-card/40 px-4 py-4 transition-colors hover:border-primary/60">
              <span className="font-mono text-xs text-muted-foreground">{i + 1}</span>
              <span className="mt-1 block text-sm">{s.title}</span>
              <span className="mt-1 block text-xs text-muted-foreground">{s.text}</span>
            </Link>
          </li>
        ))}
      </ol>
    </section>
  );
}
