"use client";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { CUSTOM_PROVIDER, LLM_PROVIDERS, providerForHost } from "@/lib/llm-providers";

/**
 * Pick a model provider (which fills in its API root) or "Other" for any OpenAI-compatible https endpoint. The host
 * stays editable either way, so a provider's regional or proxy URL can still be used.
 */
export function LlmProviderPicker({ id, host, onHostChange }: { id: string; host: string; onHostChange: (host: string) => void }) {
  const provider = providerForHost(host);

  function pick(value: string) {
    if (value === CUSTOM_PROVIDER) {
      if (provider) onHostChange("https://");
      return;
    }
    const next = LLM_PROVIDERS.find((p) => p.id === value);
    if (next) onHostChange(next.host);
  }

  return (
    <>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${id}-provider`} className="text-xs text-muted-foreground">
          Provider
        </Label>
        <Select value={provider?.id ?? CUSTOM_PROVIDER} onValueChange={pick}>
          <SelectTrigger id={`${id}-provider`} className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {LLM_PROVIDERS.map((p) => (
              <SelectItem key={p.id} value={p.id}>
                {p.name}
              </SelectItem>
            ))}
            <SelectItem value={CUSTOM_PROVIDER}>Other (OpenAI-compatible)</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${id}-host`} className="text-xs text-muted-foreground">
          API base URL (public https)
        </Label>
        <Input id={`${id}-host`} className="font-mono" placeholder="https://api.example.com/v1" value={host} onChange={(e) => onHostChange(e.target.value)} />
      </div>
    </>
  );
}

/** "API key (where to get one)" for the provider the host belongs to. */
export function ApiKeyLabel({ htmlFor, host }: { htmlFor: string; host: string }) {
  const provider = providerForHost(host);
  return (
    <Label htmlFor={htmlFor} className="text-xs text-muted-foreground">
      {provider ? `${provider.name} API key` : "API key (if the endpoint needs one)"}
      {provider ? (
        <a href={provider.keyUrl} target="_blank" rel="noreferrer" className="ml-1 text-primary underline underline-offset-4">
          get one
        </a>
      ) : null}
    </Label>
  );
}
