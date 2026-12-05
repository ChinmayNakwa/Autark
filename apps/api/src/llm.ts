import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { generateText, NoObjectGeneratedError, Output } from "ai";
import { config } from "./config.js";

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

/**
 * LLM access for the whole server, through the Vercel AI SDK (v6) and its OpenAI-compatible provider. That covers local
 * Ollama, Ollama Cloud and any other OpenAI-compatible endpoint. The call shape is the one the previous Ollama client had,
 * so callers did not change.
 */
export interface ChatOptions {
  /** Ask the model for one JSON object (OpenAI `response_format: json_object`). The reply is still returned as text. */
  json?: boolean;
  timeoutMs?: number;
  temperature?: number;
  /** Another server (a seller's own). The server-wide API key is never sent there; give apiKey if it needs one. */
  host?: string;
  apiKey?: string;
  model?: string;
}

/** A signed-in user's own LLM settings for Scout's planning. In memory only; never stored on a run or logged. */
export interface PlannerLlm {
  host: string;
  model: string;
  apiKey: string;
}

export const redactSecret = (text: string, secret: string) => (secret ? text.split(secret).join("***") : text);

/**
 * The OpenAI-compatible API root for a host. A bare origin ("http://127.0.0.1:11434", "https://ollama.com") is an
 * Ollama server, whose OpenAI-compatible API lives under /v1. A URL with a path is used as given.
 */
export function apiBase(host: string): string {
  const url = new URL(host);
  const path = url.pathname.replace(/\/+$/, "");
  return `${url.origin}${path || "/v1"}`;
}

/** chat() with the user's own host, model and key; a failure message never contains the key. */
export function chatWith(llm: PlannerLlm | undefined, base: ChatOptions): (messages: ChatMessage[]) => Promise<string> {
  return async (messages) => {
    if (!llm) return chat(messages, base);
    try {
      return await chat(messages, { ...base, host: llm.host, apiKey: llm.apiKey, model: llm.model });
    } catch (err: any) {
      throw new Error(redactSecret(String(err?.message ?? err), llm.apiKey));
    }
  };
}

/** A seller-chosen host must not bounce us to an internal address, so its requests refuse redirects. */
const noRedirectFetch: typeof fetch = (input, init) => fetch(input, { ...init, redirect: "error" });

export async function chat(messages: ChatMessage[], opts: ChatOptions = {}): Promise<string> {
  const sellerHost = opts.host !== undefined;
  const host = (opts.host ?? config.llm.baseUrl).replace(/\/$/, "");
  const apiKey = sellerHost ? (opts.apiKey ?? "") : config.llm.apiKey;
  const provider = createOpenAICompatible({
    name: "llm",
    baseURL: apiBase(host),
    ...(apiKey ? { apiKey } : {}),
    ...(sellerHost ? { fetch: noRedirectFetch } : {}),
  });
  let text: string;
  try {
    const result = await generateText({
      model: provider.chatModel(opts.model ?? config.llm.model),
      messages,
      allowSystemInMessages: true,
      temperature: opts.temperature ?? 0.2,
      // Groq free tier hits TPM 429s; a couple of retries with backoff usually clears it.
      maxRetries: 2,
      abortSignal: AbortSignal.timeout(opts.timeoutMs ?? 60_000),
      ...(opts.json ? { output: Output.json() } : {}),
    });
    text = result.text;
  } catch (err: any) {
    // JSON mode: the SDK refuses a reply that is not valid JSON, but callers want the text either way (they parse and
    // repair it themselves), so hand back what the model said.
    if (NoObjectGeneratedError.isInstance(err) && typeof err.text === "string" && err.text.trim()) return err.text.trim();
    const status = err?.statusCode ? ` ${err.statusCode}` : "";
    const body = typeof err?.responseBody === "string" ? `: ${err.responseBody.slice(0, 200)}` : "";
    throw new Error(`llm${status}${body || `: ${String(err?.message ?? err).slice(0, 200)}`}`);
  }
  if (typeof text !== "string" || !text.trim()) throw new Error("llm returned an empty message");
  return text.trim();
}

/** Whether the server's LLM answers at all (GET <api>/models), for /api/info. */
export async function llmAvailable(): Promise<boolean> {
  try {
    const headers: Record<string, string> = {};
    if (config.llm.apiKey) headers.Authorization = `Bearer ${config.llm.apiKey}`;
    const res = await fetch(`${apiBase(config.llm.baseUrl)}/models`, { headers, signal: AbortSignal.timeout(3000) });
    return res.ok;
  } catch {
    return false;
  }
}
