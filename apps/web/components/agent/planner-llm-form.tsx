"use client";

import { useState } from "react";
import { useSWRConfig } from "swr";
import { Button } from "@/components/ui/button";
import { clearPlannerLlm, savePlannerLlm } from "@/lib/api";
import { DEFAULT_PROVIDER } from "@/lib/llm-providers";
import type { AgentWalletInfo } from "@/lib/types";
import { ModelSettings, type ModelSettingsValue } from "./model-settings";

const DEFAULT_HOST = DEFAULT_PROVIDER.host;

/** The signed-in user's own model key for Scout's planning (any OpenAI-compatible provider), so their runs use their quota and not the server's. */
export function PlannerLlmForm({ current, onChanged }: { current: AgentWalletInfo["plannerLlm"]; onChanged: () => void }) {
  const [llm, setLlm] = useState<ModelSettingsValue>({ host: current?.host ?? DEFAULT_HOST, model: current?.model ?? "", apiKey: "", keyFrom: "" });
  const [working, setWorking] = useState<"save" | "remove" | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const { mutate } = useSWRConfig();
  const set = (v: Partial<ModelSettingsValue>) => setLlm((old) => ({ ...old, ...v }));
  const kept = current?.hasKey ? { ref: "planner", host: current.host } : null;

  async function save() {
    setWorking("save");
    setNotice(null);
    try {
      const saved = await savePlannerLlm({
        host: llm.host.trim() || undefined,
        model: llm.model.trim() || undefined,
        apiKey: llm.apiKey.trim() || undefined,
        keyFrom: llm.keyFrom || undefined,
      });
      set({ apiKey: "", keyFrom: "", model: saved.model });
      mutate("/agent/keys");
      setNotice({ ok: true, text: `Saved. Your runs now plan with ${saved.model}.` });
      onChanged();
    } catch (e) {
      setNotice({ ok: false, text: e instanceof Error ? e.message : "Could not save." });
    } finally {
      setWorking(null);
    }
  }

  async function remove() {
    setWorking("remove");
    setNotice(null);
    try {
      await clearPlannerLlm();
      setLlm({ host: DEFAULT_HOST, model: "", apiKey: "", keyFrom: "" });
      mutate("/agent/keys");
      setNotice({ ok: true, text: "Removed. Your runs plan on the server's key again." });
      onChanged();
    } catch (e) {
      setNotice({ ok: false, text: e instanceof Error ? e.message : "Could not remove." });
    } finally {
      setWorking(null);
    }
  }

  return (
    <div className="flex flex-col gap-3 border-t border-border pt-4">
      <div>
        <h3 className="text-sm font-medium">Your own model key for planning</h3>
        <p className="text-xs text-muted-foreground">
          {current
            ? `Your runs plan with ${current.model} using your own key.`
            : "Optional. Without it, your runs plan on the server's key. Add a key from Ollama, OpenAI, Anthropic, Gemini, Groq, OpenRouter or any OpenAI-compatible provider so they use your own quota instead."}{" "}
          The key is encrypted on the server and never shown again. It is only used to plan your tasks; the sellers you hire use their own.
        </p>
      </div>
      <ModelSettings id="llm" value={llm} onChange={set} kept={kept} serverDefault />
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={save} disabled={working !== null || (!llm.apiKey.trim() && !llm.keyFrom && !current)}>
          {working === "save" ? "Checking your key…" : current ? "Update" : "Save key"}
        </Button>
        {current ? (
          <Button size="sm" variant="outline" onClick={remove} disabled={working !== null}>
            {working === "remove" ? "Removing…" : "Remove"}
          </Button>
        ) : null}
      </div>
      {notice ? <p className={"rounded-lg border px-3 py-2 text-sm " + (notice.ok ? "border-ok/40 bg-ok/10 text-ok" : "border-bad/40 bg-bad/10 text-bad")}>{notice.text}</p> : null}
    </div>
  );
}
