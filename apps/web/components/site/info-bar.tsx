"use client";

import { short } from "@/lib/format";
import { useInfo } from "@/lib/hooks";
import { accountUrl } from "@/lib/rail";
import { useRail } from "@/lib/use-rail";

/** One line of live facts under the header: rail, asset, demo buyer, LLM. */
export function InfoBar() {
  const { data: info, error } = useInfo();
  const rail = useRail();

  if (error) return <span className="text-bad">API unreachable</span>;
  if (!info) return <span>loading…</span>;

  return (
    <>
      <span>
        network <span className="text-foreground">{info.network}</span>
      </span>
      <span>
        {rail.asset.symbol}{" "}
        <a href={accountUrl(rail.asset.id, rail) ?? undefined} target="_blank" rel="noreferrer" className="text-foreground underline-offset-4 hover:underline" title={rail.asset.id}>
          {short(rail.asset.id)}
        </a>
      </span>
      <span>
        buyer{" "}
        {info.buyer ? (
          <a href={accountUrl(info.buyer, rail) ?? undefined} target="_blank" rel="noreferrer" className="text-foreground underline-offset-4 hover:underline" title={info.buyer}>
            {short(info.buyer)}
          </a>
        ) : (
          <span className="text-warn">not configured</span>
        )}
      </span>
      <span>
        LLM <span className="text-foreground">{info.llm.model}</span> {info.llm.available ? <span className="text-ok">online</span> : <span className="text-warn">offline</span>}
      </span>
    </>
  );
}
