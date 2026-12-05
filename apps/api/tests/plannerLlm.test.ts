import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loginMessage } from "../src/auth/session.js";
import { config } from "../src/config.js";
import { db } from "../src/db.js";
import { chatCompletion } from "./llmMock.js";

const chain = vi.hoisted(() => ({ balance: 5_000_000n }));
const scout = vi.hoisted(() => ({ startTask: vi.fn() }));

vi.mock("../src/x402/chain.js", () => ({ chainClient: () => ({ readContract: async () => chain.balance }) }));
vi.mock("../src/buyer/scout.js", () => ({
  startTask: scout.startTask,
  buyCategory: vi.fn(),
  buyOnce: vi.fn(),
  getRun: vi.fn(),
  listRuns: () => [],
  getPayer: () => ({ address: "0x" + "dd".repeat(20) }),
  hasActiveRun: () => false,
}));
// No real DNS: "ollama.com" resolves to a public address, "intranet.example" to a private one.
vi.mock("node:dns/promises", () => ({
  lookup: async (host: string) => [{ address: host.startsWith("intranet") ? "10.0.0.5" : "93.184.216.34", family: 4 }],
}));

const { auth } = await import("../src/auth/routes.js");
const { agent } = await import("../src/agents/routes.js");
const { buyer } = await import("../src/buyer/routes.js");
const { chatWith } = await import("../src/llm.js");

const ORIGIN = "http://localhost:3000";
const KEY = "ab".repeat(32);
const alice = privateKeyToAccount(generatePrivateKey());
const bob = privateKeyToAccount(generatePrivateKey());
// Made-up keys generated per run so no key-like string lives in the repo (gitleaks runs over it).
const ALICE_KEY = `test-${generatePrivateKey().slice(2, 26)}`;
const SERVER_KEY = `test-${generatePrivateKey().slice(2, 26)}`;

async function loginCookie(account: typeof alice) {
  const { nonce } = (await (await auth.request("/nonce")).json()) as { nonce: string };
  const message = loginMessage({ address: account.address, nonce, issuedAt: new Date().toISOString(), uri: ORIGIN });
  const res = await auth.request("/login", {
    method: "POST",
    headers: { "Content-Type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ message, signature: await account.signMessage({ message }) }),
  });
  return (res.headers.get("set-cookie") ?? "").split(";")[0];
}
const send = (method: string, cookie?: string, body?: unknown) => ({
  method,
  headers: { "Content-Type": "application/json", ...(cookie ? { cookie } : {}) },
  body: body === undefined ? undefined : JSON.stringify(body),
});

const fetchMock = vi.fn();
let aliceCookie: string;
let bobCookie: string;

/** The LLM (OpenAI-compatible chat completions) answers "ok" unless the test says otherwise. */
const ollamaOk = () => fetchMock.mockImplementation(async () => chatCompletion("ok"));
/** The Authorization header a fetch call sent, whatever shape the headers came in. */
const authOf = (init: RequestInit) => new Headers(init.headers).get("authorization");

beforeEach(async () => {
  config.secretsKey = KEY;
  config.buyerToken = "";
  config.llm.apiKey = SERVER_KEY;
  chain.balance = 5_000_000n;
  scout.startTask.mockReset();
  scout.startTask.mockReturnValue({ id: "run12345" });
  fetchMock.mockReset();
  ollamaOk();
  vi.stubGlobal("fetch", fetchMock);
  db.exec("DELETE FROM users; DELETE FROM sessions; DELETE FROM auth_nonces; DELETE FROM withdrawals; DELETE FROM ledger");
  aliceCookie = await loginCookie(alice);
  bobCookie = await loginCookie(bob);
});
afterEach(() => vi.unstubAllGlobals());

describe("a user's own Ollama key for Scout's planning", () => {
  it("needs a sign-in", async () => {
    expect((await agent.request("/llm", send("PUT", undefined, { apiKey: ALICE_KEY }))).status).toBe(401);
    expect((await agent.request("/llm", send("DELETE"))).status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("is checked with one tiny call using the user's key, then stored encrypted and never shown again", async () => {
    const res = await agent.request("/llm", send("PUT", aliceCookie, { apiKey: ALICE_KEY, model: "gpt-oss:20b" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ host: "https://ollama.com", model: "gpt-oss:20b", hasKey: true });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe("https://ollama.com/v1/chat/completions");
    expect(authOf(init)).toBe(`Bearer ${ALICE_KEY}`);

    const stored = db.prepare("SELECT llm_key_enc FROM users WHERE address = ?").get(alice.address.toLowerCase()) as { llm_key_enc: string };
    expect(stored.llm_key_enc).toMatch(/^v1:/);
    expect(stored.llm_key_enc).not.toContain(ALICE_KEY);

    const info = await (await agent.request("/", send("GET", aliceCookie))).text();
    expect(info).toContain('"hasKey":true');
    expect(info).not.toContain(ALICE_KEY);
    expect(info).not.toContain(stored.llm_key_enc);
  });

  it("is saved only if the check works; a failure stores nothing and never echoes the key", async () => {
    fetchMock.mockImplementation(async () => new Response(`bad key ${ALICE_KEY}`, { status: 401 }));
    const res = await agent.request("/llm", send("PUT", aliceCookie, { apiKey: ALICE_KEY }));
    expect(res.status).toBe(400);
    const text = await res.text();
    expect(text).toContain("did not work");
    expect(text).not.toContain(ALICE_KEY);
    expect((db.prepare("SELECT llm_key_enc FROM users WHERE address = ?").get(alice.address.toLowerCase()) as any).llm_key_enc).toBeNull();
  });

  it("asks for a key on Ollama cloud and refuses private or non-https hosts without calling them", async () => {
    expect((await agent.request("/llm", send("PUT", aliceCookie, {}))).status).toBe(400);
    expect((await agent.request("/llm", send("PUT", aliceCookie, { host: "https://intranet.example", apiKey: ALICE_KEY }))).status).toBe(400);
    expect((await agent.request("/llm", send("PUT", aliceCookie, { host: "http://ollama.com", apiKey: ALICE_KEY }))).status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("keeps the stored key when only the model changes, and each user's settings are their own", async () => {
    await agent.request("/llm", send("PUT", aliceCookie, { apiKey: ALICE_KEY, model: "model-a" }));
    const res = await agent.request("/llm", send("PUT", aliceCookie, { model: "model-b" }));
    expect(await res.json()).toEqual({ host: "https://ollama.com", model: "model-b", hasKey: true });
    expect(authOf(fetchMock.mock.calls[1][1])).toBe(`Bearer ${ALICE_KEY}`);

    const bobInfo = (await (await agent.request("/", send("GET", bobCookie))).json()) as any;
    expect(bobInfo.plannerLlm).toBeNull();
  });

  it("works with any OpenAI-compatible provider: the host's API path is kept, a pasted endpoint is trimmed to its root", async () => {
    const cases = [
      ["https://api.groq.com/openai/v1", "https://api.groq.com/openai/v1"],
      ["https://openrouter.ai/api/v1/", "https://openrouter.ai/api/v1"],
      ["https://generativelanguage.googleapis.com/v1beta/openai", "https://generativelanguage.googleapis.com/v1beta/openai"],
      ["https://api.openai.com/v1/chat/completions", "https://api.openai.com/v1"],
    ];
    for (const [given, saved] of cases) {
      fetchMock.mockClear();
      const res = await agent.request("/llm", send("PUT", aliceCookie, { host: given, apiKey: ALICE_KEY, model: "some-model" }));
      expect(res.status).toBe(200);
      expect(((await res.json()) as any).host).toBe(saved);
      expect(String(fetchMock.mock.calls[0][0])).toBe(`${saved}/chat/completions`);
    }
  });

  it("refuses a host with credentials or a query, and asks another provider which model to use", async () => {
    for (const host of ["https://user:pw@api.openai.com/v1", "https://api.openai.com/v1?key=x", "https://api.openai.com/v1/a%20b"]) {
      expect((await agent.request("/llm", send("PUT", aliceCookie, { host, apiKey: ALICE_KEY, model: "m" }))).status).toBe(400);
    }
    const res = await agent.request("/llm", send("PUT", aliceCookie, { host: "https://api.openai.com/v1", apiKey: ALICE_KEY }));
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("name the model");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("never sends a saved key to a different host", async () => {
    await agent.request("/llm", send("PUT", aliceCookie, { apiKey: ALICE_KEY, model: "model-a" }));
    fetchMock.mockClear();
    const res = await agent.request("/llm", send("PUT", aliceCookie, { host: "https://api.openai.com/v1", model: "gpt-x" }));
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).hasKey).toBe(false);
    expect(authOf(fetchMock.mock.calls[0][1])).toBeNull();
  });

  it("removing it puts the user back on the server's key", async () => {
    await agent.request("/llm", send("PUT", aliceCookie, { apiKey: ALICE_KEY }));
    expect((await agent.request("/llm", send("DELETE", aliceCookie))).status).toBe(200);
    expect(((await (await agent.request("/", send("GET", aliceCookie))).json()) as any).plannerLlm).toBeNull();
    const run = await buyer.request("/run", send("POST", aliceCookie, { task: "hello", budget: "0.01", dryRun: true }));
    expect(run.status).toBe(202);
    expect(scout.startTask.mock.calls[0][0].llm).toBeUndefined();
  });

  it("limits how often settings can be saved", async () => {
    const { savePlannerLlm } = await import("../src/agents/llm.js");
    const stranger = privateKeyToAccount(generatePrivateKey()).address; // its own counter, so other tests are unaffected
    const t = Date.now();
    for (let i = 0; i < 20; i++) await savePlannerLlm({ apiKey: ALICE_KEY }, stranger, t);
    await expect(savePlannerLlm({ apiKey: ALICE_KEY }, stranger, t)).rejects.toThrow(/at most 20/);
  });
});

describe("runs use the signed-in user's key for planning", () => {
  it("a saved key goes to startTask for that user only", async () => {
    await agent.request("/llm", send("PUT", aliceCookie, { apiKey: ALICE_KEY, model: "mine" }));
    await buyer.request("/run", send("POST", aliceCookie, { task: "hello", budget: "0.01", dryRun: true }));
    expect(scout.startTask.mock.calls[0][0].llm).toEqual({ host: "https://ollama.com", model: "mine", apiKey: ALICE_KEY });

    await buyer.request("/run", send("POST", bobCookie, { task: "hello", budget: "0.01", dryRun: true }));
    expect(scout.startTask.mock.calls[1][0].llm).toBeUndefined();
    await buyer.request("/run", send("POST", undefined, { task: "hello", budget: "0.01", dryRun: true }));
    expect(scout.startTask.mock.calls[2][0].llm).toBeUndefined();
  });

  it("a key that can no longer be decrypted stops the run with a clear message instead of using the server's key", async () => {
    await agent.request("/llm", send("PUT", aliceCookie, { apiKey: ALICE_KEY }));
    config.secretsKey = "cd".repeat(32);
    const res = await buyer.request("/run", send("POST", aliceCookie, { task: "hello", budget: "0.01", dryRun: true }));
    expect(res.status).toBe(409);
    expect(((await res.json()) as any).error).toMatch(/save it again/);
    expect(scout.startTask).not.toHaveBeenCalled();
  });

  it("chatWith sends the user's key and never the server's; without settings it uses the server's", async () => {
    const mine = { host: "https://ollama.com", model: "m", apiKey: ALICE_KEY };
    await chatWith(mine, { json: true })([{ role: "user", content: "hi" }]);
    expect(authOf(fetchMock.mock.calls[0][1])).toBe(`Bearer ${ALICE_KEY}`);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).model).toBe("m");

    await chatWith(undefined, { json: true })([{ role: "user", content: "hi" }]);
    expect(authOf(fetchMock.mock.calls[1][1])).toBe(`Bearer ${SERVER_KEY}`);
  });

  it("a planning failure message never contains the user's key", async () => {
    fetchMock.mockImplementation(async () => new Response(`denied for ${ALICE_KEY}`, { status: 403 }));
    const err = await chatWith({ host: "https://ollama.com", model: "m", apiKey: ALICE_KEY }, {})([{ role: "user", content: "hi" }]).catch((e) => e);
    expect(String(err.message)).toContain("403");
    expect(String(err.message)).not.toContain(ALICE_KEY);
  });
});

describe("saved keys and model lists", () => {
  const GROQ = "https://api.groq.com/openai/v1";
  // A fresh wallet per test: the save limit (20 an hour) counts every save this file's other tests made.
  let carolCookie: string;
  beforeEach(async () => {
    carolCookie = await loginCookie(privateKeyToAccount(generatePrivateKey()));
  });
  const models = (ids: string[]) => new Response(JSON.stringify({ object: "list", data: ids.map((id) => ({ id })) }), { status: 200 });

  it("lists a provider's models with the pasted key, sorted, without its 'models/' prefix", async () => {
    fetchMock.mockImplementation(async () => models(["b-model", "a-model", "models/gemini-x", "bad id!"]));
    const res = await agent.request("/models", send("POST", carolCookie, { host: GROQ, apiKey: ALICE_KEY }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ models: ["a-model", "b-model", "gemini-x"] });
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe(`${GROQ}/models`);
    expect(authOf(init)).toBe(`Bearer ${ALICE_KEY}`);
  });

  it("lists the wallet's saved keys by reference only, and uses one for the same host", async () => {
    await agent.request("/llm", send("PUT", carolCookie, { host: GROQ, apiKey: ALICE_KEY, model: "m" }));
    const keys = await (await agent.request("/keys", send("GET", carolCookie))).text();
    expect(JSON.parse(keys)).toEqual({ keys: [{ ref: "planner", label: "your planning key (m)", host: GROQ }] });
    expect(keys).not.toContain(ALICE_KEY);
    expect((await (await agent.request("/keys", send("GET", bobCookie))).json()) as any).toEqual({ keys: [] });

    fetchMock.mockClear();
    fetchMock.mockImplementation(async () => models(["m"]));
    expect((await agent.request("/models", send("POST", carolCookie, { host: GROQ, keyFrom: "planner" }))).status).toBe(200);
    expect(authOf(fetchMock.mock.calls[0][1])).toBe(`Bearer ${ALICE_KEY}`);
  });

  it("never sends a saved key to another host, and nobody can use another wallet's key", async () => {
    await agent.request("/llm", send("PUT", carolCookie, { host: GROQ, apiKey: ALICE_KEY, model: "m" }));
    fetchMock.mockClear();
    const elsewhere = await agent.request("/models", send("POST", carolCookie, { host: "https://api.openai.com/v1", keyFrom: "planner" }));
    expect(elsewhere.status).toBe(400);
    expect(await elsewhere.text()).toContain("belongs to");
    expect((await agent.request("/models", send("POST", bobCookie, { host: GROQ, keyFrom: "planner" }))).status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("says plainly when the provider refuses the key", async () => {
    fetchMock.mockImplementation(async () => new Response("no", { status: 401 }));
    const res = await agent.request("/models", send("POST", carolCookie, { host: GROQ, apiKey: ALICE_KEY }));
    expect(res.status).toBe(502);
    expect(await res.text()).toContain("check the API key");
  });
});
