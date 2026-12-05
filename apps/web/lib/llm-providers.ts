/**
 * Model providers a user can bring their own key for. Every one speaks the OpenAI chat-completions API; `host` is its
 * API root as the server stores it (a bare origin means Ollama, which serves that API under /v1). The model names are
 * examples for the placeholder only: the server checks the real one with a tiny call before saving.
 */
export interface LlmProvider {
  id: string;
  name: string;
  host: string;
  keyUrl: string;
  exampleModel: string;
}

export const LLM_PROVIDERS: LlmProvider[] = [
  { id: "ollama", name: "Ollama Cloud", host: "https://ollama.com", keyUrl: "https://ollama.com/settings/keys", exampleModel: "gpt-oss:20b" },
  { id: "openai", name: "OpenAI", host: "https://api.openai.com/v1", keyUrl: "https://platform.openai.com/api-keys", exampleModel: "gpt-4.1-mini" },
  { id: "anthropic", name: "Anthropic", host: "https://api.anthropic.com/v1", keyUrl: "https://console.anthropic.com/settings/keys", exampleModel: "claude-haiku-5-5" },
  {
    id: "gemini",
    name: "Google Gemini",
    host: "https://generativelanguage.googleapis.com/v1beta/openai",
    keyUrl: "https://aistudio.google.com/apikey",
    exampleModel: "gemini-2.5-flash",
  },
  { id: "groq", name: "Groq", host: "https://api.groq.com/openai/v1", keyUrl: "https://console.groq.com/keys", exampleModel: "llama-3.3-70b-versatile" },
  { id: "openrouter", name: "OpenRouter", host: "https://openrouter.ai/api/v1", keyUrl: "https://openrouter.ai/keys", exampleModel: "openai/gpt-oss-120b" },
  { id: "mistral", name: "Mistral", host: "https://api.mistral.ai/v1", keyUrl: "https://console.mistral.ai/api-keys", exampleModel: "mistral-small-latest" },
  { id: "deepseek", name: "DeepSeek", host: "https://api.deepseek.com/v1", keyUrl: "https://platform.deepseek.com/api_keys", exampleModel: "deepseek-chat" },
  {
    id: "together",
    name: "Together AI",
    host: "https://api.together.xyz/v1",
    keyUrl: "https://api.together.ai/settings/api-keys",
    exampleModel: "meta-llama/Llama-3.3-70B-Instruct-Turbo",
  },
];

export const CUSTOM_PROVIDER = "custom";
export const DEFAULT_PROVIDER = LLM_PROVIDERS[0];

const trim = (h: string) => h.trim().replace(/\/+$/, "");

/** The provider a saved host belongs to, or undefined for a custom OpenAI-compatible host. */
export function providerForHost(host: string): LlmProvider | undefined {
  const h = trim(host);
  const exact = LLM_PROVIDERS.find((p) => p.host === h);
  if (exact) return exact;
  try {
    const origin = new URL(h).origin;
    return LLM_PROVIDERS.find((p) => new URL(p.host).origin === origin);
  } catch {
    return undefined;
  }
}
