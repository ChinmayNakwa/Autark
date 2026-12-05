import type { FirmView } from "@/lib/types";

export function ActivityLog({ activity }: { activity: FirmView["activity"] }) {
  return (
    <section className="mt-8">
      <h2 className="mb-3 text-xs uppercase tracking-widest text-muted-foreground">Activity</h2>
      <ul className="divide-y divide-border/60 rounded-xl border border-border text-sm">
        {activity.map((a) => (
          <li key={a.id} className="flex flex-col gap-1 px-4 py-2 sm:flex-row sm:gap-4">
            <time dateTime={a.ts} className="shrink-0 font-mono text-xs text-muted-foreground sm:w-44 sm:pt-0.5">
              {new Date(a.ts).toLocaleString()}
            </time>
            <span className="min-w-0">{a.detail}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
