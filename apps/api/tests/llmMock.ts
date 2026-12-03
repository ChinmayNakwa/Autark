import { vi } from "vitest";

/**
 * The server talks to its LLM through the AI SDK's OpenAI-compatible provider, so a stubbed LLM answers
 * POST <base>/chat/completions with an OpenAI-style body.
 */
export const chatCompletion = (content: string) =>
  new Response(
    JSON.stringify({
      id: "chatcmpl-test",
      object: "chat.completion",
      created: 0,
      model: "test-model",
      choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );

export const isChatCompletions = (url: string) => url.endsWith("/chat/completions");

/** Stubs global fetch so every chat completion answers `reply(body)`; other URLs fall through to `other`. */
export function stubLlm(reply: (body: any, url: string, init?: RequestInit) => string | Response, other?: (url: string, init?: RequestInit) => Promise<Response>) {
  const mock = vi.fn(async (input: any, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (isChatCompletions(url)) {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      const r = reply(body, url, init);
      return typeof r === "string" ? chatCompletion(r) : r;
    }
    if (other) return other(url, init);
    throw new Error(`unexpected fetch ${url}`);
  });
  vi.stubGlobal("fetch", mock);
  return mock;
}
