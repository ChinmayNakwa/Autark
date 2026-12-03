import { afterEach, describe, expect, it, vi } from "vitest";
import { apiBase, chat, chatWith, llmAvailable, redactSecret } from "../src/llm.js";
import { stubLlm } from "./llmMock.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("apiBase", () => {
  it("adds /v1 to a bare Ollama origin and keeps an explicit path", () => {
    expect(apiBase("http://127.0.0.1:11434")).toBe("http://127.0.0.1:11434/v1");
    expect(apiBase("https://ollama.com/")).toBe("https://ollama.com/v1");
    expect(apiBase("https://api.example.com/openai/v1/")).toBe("https://api.example.com/openai/v1");
  });
});

describe("chat", () => {
  it("posts an OpenAI-style chat completion to the server's LLM and returns the trimmed text", async () => {
    const fetchMock = stubLlm(() => "  hello  ");
    const out = await chat([{ role: "user", content: "hi" }], { temperature: 0 });
    expect(out).toBe("hello");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://llm.test/v1/chat/completions");
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({ model: "qwen2.5:7b", temperature: 0, messages: [{ role: "user", content: "hi" }] });
    expect(body.response_format).toBeUndefined();
  });

  it("in JSON mode still returns a reply that is not valid JSON, for the caller to repair", async () => {
    stubLlm(() => 'Sure! {"a": 1');
    expect(await chat([{ role: "user", content: "json please" }], { json: true })).toBe('Sure! {"a": 1');
  });

  it("asks for a JSON object when json is set", async () => {
    const fetchMock = stubLlm(() => '{"a":1}');
    expect(await chat([{ role: "user", content: "json please" }], { json: true })).toBe('{"a":1}');
    expect(JSON.parse(String((fetchMock.mock.calls[0] as any)[1].body)).response_format).toEqual({ type: "json_object" });
  });

  it("keeps system messages", async () => {
    const fetchMock = stubLlm(() => "ok");
    await chat([
      { role: "system", content: "be brief" },
      { role: "user", content: "hi" },
    ]);
    expect(JSON.parse(String((fetchMock.mock.calls[0] as any)[1].body)).messages[0]).toEqual({ role: "system", content: "be brief" });
  });

  it("sends a seller's own host its own key (never the server's) and refuses redirects", async () => {
    const fetchMock = stubLlm(() => "ok");
    await chat([{ role: "user", content: "hi" }], { host: "https://seller-llm.example.org", apiKey: "seller-key", model: "m1" });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://seller-llm.example.org/v1/chat/completions");
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer seller-key");
    expect(init.redirect).toBe("error");
    expect(JSON.parse(String(init.body)).model).toBe("m1");
  });

  it("fails on an empty reply", async () => {
    stubLlm(() => "   ");
    await expect(chat([{ role: "user", content: "hi" }])).rejects.toThrow(/empty/);
  });

  it("reports the status of a failed call", async () => {
    stubLlm(() => new Response("model not found", { status: 404 }));
    await expect(chat([{ role: "user", content: "hi" }])).rejects.toThrow(/llm 404/);
  });
});

describe("chatWith", () => {
  it("never leaks the user's key in an error", async () => {
    stubLlm(() => new Response("bad key sk-secret-123", { status: 401 }));
    const run = chatWith({ host: "https://user-llm.example.org", model: "m", apiKey: "sk-secret-123" }, {});
    await expect(run([{ role: "user", content: "hi" }])).rejects.toThrow(/\*\*\*/);
    await expect(run([{ role: "user", content: "hi" }])).rejects.not.toThrow(/sk-secret-123/);
  });

  it("uses the server LLM when the user has none", async () => {
    const fetchMock = stubLlm(() => "ok");
    await chatWith(undefined, {})([{ role: "user", content: "hi" }]);
    expect(String((fetchMock.mock.calls[0] as any)[0])).toBe("http://llm.test/v1/chat/completions");
  });

  it("redactSecret leaves text alone without a secret", () => {
    expect(redactSecret("abc", "")).toBe("abc");
  });
});

describe("llmAvailable", () => {
  it("is true when <api>/models answers", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}", { status: 200 })),
    );
    expect(await llmAvailable()).toBe(true);
    expect(String((fetch as any).mock.calls[0][0])).toBe("http://llm.test/v1/models");
  });

  it("is false when the LLM is down", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("ECONNREFUSED");
      }),
    );
    expect(await llmAvailable()).toBe(false);
  });
});
