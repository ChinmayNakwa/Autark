"use client";

import { useState } from "react";
import useSWR from "swr";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { fetcher, listModels, type SavedKey } from "@/lib/api";
import { providerForHost } from "@/lib/llm-providers";
import { ApiKeyLabel, LlmProviderPicker } from "./llm-provider-picker";

export interface ModelSettingsValue {
  host: string;
  model: string;
  /** A newly pasted key; empty = none pasted. */
  apiKey: string;
  /** A saved key to reuse ("planner", "agent:<id>", "chain:<id>"); empty = none. */
  keyFrom: string;
}

const PASTE = "paste";
const KEEP = "keep";
const norm = (h: string) => h.trim().replace(/\/+$/, "");

/**
 * Provider, key and model for anything that calls a model: the planning key, an LLM agent, a chain's finish step.
 * The key is pasted, kept (the one this item already saved), or reused from another saved key for the same host; the
 * server never sends a key to a host other than its own. "Load models" fills the model field's suggestions.
 */
export function ModelSettings({
  id,
  value,
  onChange,
  kept,
  serverDefault,
}: {
  id: string;
  value: ModelSettingsValue;
  onChange: (v: Partial<ModelSettingsValue>) => void;
  /** The key this very item already saved, if any: kept when nothing else is chosen, while the host stays the same. */
  kept?: { ref: string; host: string } | null;
  /** Leaving the model empty uses the server's default (the planning key only). */
  serverDefault?: boolean;
}) {
  const { data } = useSWR<{ keys: SavedKey[] }>("/agent/keys", fetcher);
  const host = norm(value.host);
  const keptHere = Boolean(kept && kept.host === host);
  const reusable = (data?.keys ?? []).filter((k) => k.host === host && k.ref !== kept?.ref);
  const [pasting, setPasting] = useState(false);
  const [models, setModels] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

  // A saved key only fits its own host: a new provider starts with the first saved key that fits it (or none), and
  // the models loaded for the old one are dropped.
  function changeHost(next: string) {
    const fits = (data?.keys ?? []).find((k) => k.host === norm(next) && k.ref !== kept?.ref);
    const keepsOwn = Boolean(kept && kept.host === norm(next));
    setPasting(false);
    setModels([]);
    setNote(null);
    onChange({ host: next, keyFrom: !keepsOwn && fits ? fits.ref : "", apiKey: "" });
  }

  const source = value.keyFrom || (pasting || value.apiKey || (!keptHere && !reusable.length) ? PASTE : keptHere ? KEEP : PASTE);

  function pick(next: string) {
    setPasting(next === PASTE);
    onChange(next === PASTE || next === KEEP ? { keyFrom: "" } : { keyFrom: next, apiKey: "" });
  }

  async function load() {
    setLoading(true);
    setNote(null);
    try {
      const keyFrom = value.keyFrom || (source === KEEP && kept ? kept.ref : undefined);
      const { models } = await listModels({ host: value.host.trim(), apiKey: value.apiKey.trim() || undefined, keyFrom });
      setModels(models);
      setNote(models.length ? { ok: true, text: `${models.length} models: pick one or type a name.` } : { ok: false, text: "The provider listed no models; type the name." });
    } catch (e) {
      setNote({ ok: false, text: e instanceof Error ? e.message : "Could not load the models." });
    } finally {
      setLoading(false);
    }
  }

  const provider = providerForHost(value.host);
  const canLoad = Boolean(host) && (Boolean(value.apiKey.trim()) || source !== PASTE);

  return (
    <div className="flex flex-col gap-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <LlmProviderPicker id={id} host={value.host} onHostChange={changeHost} />
        {keptHere || reusable.length ? (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${id}-key-source`} className="text-xs text-muted-foreground">
              Key
            </Label>
            <Select value={source} onValueChange={pick}>
              <SelectTrigger id={`${id}-key-source`} className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {keptHere ? <SelectItem value={KEEP}>keep the key saved here</SelectItem> : null}
                {reusable.map((k) => (
                  <SelectItem key={k.ref} value={k.ref}>
                    use {k.label}
                  </SelectItem>
                ))}
                <SelectItem value={PASTE}>paste a new key</SelectItem>
              </SelectContent>
            </Select>
          </div>
        ) : null}
        {source === PASTE ? (
          <div className="flex flex-col gap-1.5">
            <ApiKeyLabel htmlFor={`${id}-key`} host={value.host} />
            <Input
              id={`${id}-key`}
              type="password"
              autoComplete="off"
              className="font-mono"
              placeholder="paste your key"
              value={value.apiKey}
              onChange={(e) => onChange({ apiKey: e.target.value, keyFrom: "" })}
            />
          </div>
        ) : null}
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${id}-model`} className="text-xs text-muted-foreground">
            Model
          </Label>
          <div className="flex gap-2">
            <Input
              id={`${id}-model`}
              list={`${id}-models`}
              className="font-mono"
              placeholder={serverDefault && provider?.id === "ollama" ? "server default" : `e.g. ${provider?.exampleModel ?? "the model name"}`}
              value={value.model}
              onChange={(e) => onChange({ model: e.target.value })}
            />
            <Button type="button" size="sm" variant="outline" className="h-auto shrink-0" onClick={load} disabled={!canLoad || loading} title="Ask the provider which models your key can use">
              {loading ? "Loading…" : "Load models"}
            </Button>
          </div>
          <datalist id={`${id}-models`}>
            {models.map((m) => (
              <option key={m} value={m} />
            ))}
          </datalist>
        </div>
      </div>
      {note ? <p className={"text-xs " + (note.ok ? "text-muted-foreground" : "text-bad")}>{note.text}</p> : null}
    </div>
  );
}
