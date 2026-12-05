"use client";

import { Popover } from "radix-ui";
import { useInfo } from "@/lib/hooks";
import { cn } from "@/lib/utils";
import { InfoBar } from "./info-bar";

/**
 * The live facts (network, asset, demo buyer, LLM) folded into one chip: a dot that is green when everything answers,
 * amber when something is missing, red when the API cannot be reached. Click it for the details.
 */
export function StatusChip() {
  const { data: info, error } = useInfo();
  const tone = error ? "bad" : !info ? "muted" : info.llm.available && info.buyer ? "ok" : "warn";
  const label = error ? "API down" : !info ? "loading" : (info.network.split(":")[1] ?? info.network);

  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button
          type="button"
          className="inline-flex items-center gap-1.5 rounded-full border border-hairline px-2.5 py-1 font-mono text-[11px] text-muted-foreground transition-colors hover:text-foreground"
          aria-label={`Status: ${label}${info ? `, LLM ${info.llm.available ? "online" : "offline"}` : ""}. Show details`}
        >
          <span
            aria-hidden
            className={cn(
              "size-1.5 rounded-full",
              tone === "ok" && "bg-ok",
              tone === "warn" && "bg-warn",
              tone === "bad" && "bg-bad",
              tone === "muted" && "bg-muted-foreground",
            )}
          />
          {label}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={8}
          className="z-[60] flex w-64 flex-col gap-2 rounded-xl border border-border bg-popover p-3 font-mono text-[11px] text-muted-foreground shadow-lg [&>span]:flex [&>span]:justify-between [&>span]:gap-3"
        >
          <InfoBar />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
