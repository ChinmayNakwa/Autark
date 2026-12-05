import type { Context } from "hono";
import { z } from "zod";
import { ASSET_SYMBOL, config, fromUnits, MAX_PRICE_UNITS } from "../config.js";
import { decryptSecret, encryptSecret, SecretsError, secretsConfigured } from "../crypto/secrets.js";
import { db } from "../db.js";
import { apiBase, chat } from "../llm.js";
import { endpointBlockedReason } from "../registry/probe.js";
import { getService, registerForWallet, type Service, slug, walletOwner } from "../registry/store.js";
import { paidRoute, pausedRefusal, ServiceError } from "../x402/paidRoute.js";

export const DEFAULT_HOST = "https://ollama.com";

/** Ollama cloud refuses every call without a key, whichever path the host was given with. */
export const needsOllamaKey = (host: string, keyEnc: string | null | undefined) => !keyEnc && new URL(host).origin === DEFAULT_HOST;
const OLLAMA_KEY_MISSING = "Ollama cloud needs your API key (ollama.com/settings/keys)";
export const MAX_TEXT_CHARS = 4000;
export const MAX_ANSWER_CHARS = 20_000;
export const MAX_PROMPT_CHARS = 4000;
const CALL_TIMEOUT_MS = 40_000;

/** A form problem the seller can fix (status says which kind). */
export class HostedError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 403 | 409 | 429 | 502 | 503 = 400,
  ) {
    super(message);
  }
}

export interface HostedAgent {
  serviceId: string;
  /** Wallet that owns the listing (lower case). */
  owner: string;
  host: string;
  model: string;
  systemPrompt: string;
  /** Encrypted API key, or null when the host needs none. */
  apiKeyEnc: string | null;
}

const rowToAgent = (r: any): HostedAgent => ({
  serviceId: r.service_id,
  owner: r.owner,
  host: r.host,
  model: r.model,
  systemPrompt: r.system_prompt,
  apiKeyEnc: r.api_key_enc,
});

export const getHosted = (serviceId: string): HostedAgent | undefined => {
  const r = db.prepare("SELECT * FROM hosted_sellers WHERE service_id = ?").get(serviceId);
  return r ? rowToAgent(r) : undefined;
};

/** What the Sell tab may show about a wallet's agents. Never the key. */
export function listHostedFor(wallet: string): Record<string, { host: string; model: string; systemPrompt: string; hasKey: boolean }> {
  const rows = db.prepare("SELECT * FROM hosted_sellers WHERE owner = ?").all(wallet.toLowerCase()).map(rowToAgent);
  return Object.fromEntries(rows.map((a) => [a.serviceId, { host: a.host, model: a.model, systemPrompt: a.systemPrompt, hasKey: Boolean(a.apiKeyEnc) }]));
}

// ---- saved keys and model lists (the planner key, LLM agents and chains share them) -------------------------------

/** A key the wallet already saved, by reference: what it is for and the host it belongs to. Never the key itself. */
export interface SavedKey {
  ref: string;
  label: string;
  host: string;
}

/** "planner", "agent:<id>" or "chain:<id>": where a saved key lives. */
export const keyRef = z.string().regex(/^(planner|agent:[a-z0-9-]{2,64}|chain:[a-z0-9-]{2,64})$/, "unknown saved key");

/** Every API key this wallet has saved, so a form can offer "use the key I saved for ..." instead of pasting it again. */
export function savedKeys(wallet: string): SavedKey[] {
  const who = wallet.toLowerCase();
  const out: SavedKey[] = [];
  const me = db.prepare("SELECT llm_host, llm_model, llm_key_enc FROM users WHERE address = ?").get(who) as
    | { llm_host: string | null; llm_model: string | null; llm_key_enc: string | null }
    | undefined;
  if (me?.llm_key_enc && me.llm_host) out.push({ ref: "planner", label: `your planning key (${me.llm_model})`, host: me.llm_host });
  for (const r of db.prepare("SELECT service_id, host, model FROM hosted_sellers WHERE owner = ? AND api_key_enc IS NOT NULL ORDER BY service_id").all(who) as {
    service_id: string;
    host: string;
    model: string;
  }[])
    out.push({ ref: `agent:${r.service_id}`, label: `LLM agent ${r.service_id} (${r.model})`, host: r.host });
  for (const r of db.prepare("SELECT service_id, finish_json FROM chain_sellers WHERE owner = ? AND finish_key_enc IS NOT NULL ORDER BY service_id").all(who) as {
    service_id: string;
    finish_json: string;
  }[]) {
    const f = JSON.parse(r.finish_json) as { host: string; model: string };
    out.push({ ref: `chain:${r.service_id}`, label: `chain ${r.service_id} (${f.model})`, host: f.host });
  }
  return out;
}

/**
 * The encrypted key a reference names. Only this wallet's own keys, and only for the host the key was saved for: a key
 * is never sent to a provider other than its own.
 */
export function keyFromRef(wallet: string, ref: string, host: string): string {
  const who = wallet.toLowerCase();
  let saved: { host: string; keyEnc: string | null } | undefined;
  if (ref === "planner") {
    const r = db.prepare("SELECT llm_host, llm_key_enc FROM users WHERE address = ?").get(who) as { llm_host: string | null; llm_key_enc: string | null } | undefined;
    if (r?.llm_host) saved = { host: r.llm_host, keyEnc: r.llm_key_enc };
  } else if (ref.startsWith("agent:")) {
    const a = getHosted(ref.slice(6));
    if (a && a.owner === who) saved = { host: a.host, keyEnc: a.apiKeyEnc };
  } else if (ref.startsWith("chain:")) {
    const r = db.prepare("SELECT finish_json, finish_key_enc FROM chain_sellers WHERE service_id = ? AND owner = ?").get(ref.slice(6), who) as
      | { finish_json: string | null; finish_key_enc: string | null }
      | undefined;
    if (r?.finish_json) saved = { host: (JSON.parse(r.finish_json) as { host: string }).host, keyEnc: r.finish_key_enc };
  }
  if (!saved?.keyEnc) throw new HostedError("that saved key was not found; paste the key instead");
  if (saved.host !== host) throw new HostedError(`that saved key belongs to ${saved.host}; pick that provider or paste a key for ${host}`);
  return saved.keyEnc;
}

const modelsForm = z.object({
  host: z.string().trim(),
  apiKey: z
    .string()
    .trim()
    .max(500)
    .optional()
    .transform((k) => k || undefined),
  keyFrom: keyRef.optional(),
});
const MODELS_LIMIT = 30;
const MODELS_WINDOW_MS = 3_600_000;
const modelsLog = new Map<string, number[]>();

/** The models a provider offers (GET <api>/models), with the pasted key or a saved one, so a form can offer a dropdown. */
export async function listModels(raw: unknown, wallet: string, now = Date.now()): Promise<{ models: string[] }> {
  const f = modelsForm.parse(raw);
  const who = wallet.toLowerCase();
  const recent = (modelsLog.get(who) ?? []).filter((t) => now - t < MODELS_WINDOW_MS);
  if (recent.length >= MODELS_LIMIT) throw new HostedError(`at most ${MODELS_LIMIT} model lists per hour`, 429);
  modelsLog.set(who, [...recent, now]);

  const host = await checkHost(f.host);
  let apiKey = f.apiKey ?? "";
  if (!apiKey && f.keyFrom) {
    try {
      apiKey = decryptSecret(keyFromRef(who, f.keyFrom, host));
    } catch (err) {
      if (err instanceof HostedError) throw err;
      throw new HostedError("that saved key cannot be read; paste the key instead", 409);
    }
  }
  const headers: Record<string, string> = { accept: "application/json" };
  if (apiKey) {
    headers.authorization = `Bearer ${apiKey}`;
    // Anthropic's own model list takes its native key header; its chat endpoint accepts the bearer token.
    if (new URL(host).hostname === "api.anthropic.com") Object.assign(headers, { "x-api-key": apiKey, "anthropic-version": "2023-06-01" });
  }
  let res: Response;
  try {
    res = await fetch(`${apiBase(host)}/models`, { headers, redirect: "error", signal: AbortSignal.timeout(10_000) });
  } catch (err: any) {
    throw new HostedError(`could not reach ${host}: ${redact(String(err?.message ?? err), apiKey).slice(0, 160)}`, 502);
  }
  if (!res.ok) throw new HostedError(`${host} answered ${res.status} when asked for its models${res.status === 401 || res.status === 403 ? ": check the API key" : ""}`, 502);
  const body = (await res.json().catch(() => null)) as { data?: unknown; models?: unknown } | null;
  const list = Array.isArray(body?.data) ? body.data : Array.isArray(body?.models) ? body.models : [];
  const ids = list
    .map((m: any) => (typeof m === "string" ? m : (m?.id ?? m?.name)))
    .filter((id: unknown): id is string => typeof id === "string")
    .map((id: string) => id.replace(/^models\//, ""))
    .filter((id: string) => /^[\w.:/-]{1,80}$/.test(id));
  return { models: [...new Set(ids)].sort().slice(0, 500) };
}

/** The fixed request/answer shape of every LLM agent. The description is in the schema so each agent is its own kind of job to a buyer. */
export const agentInputSchema = (description: string) => ({
  type: "object",
  properties: { text: { type: "string", minLength: 1, maxLength: MAX_TEXT_CHARS, description: description.slice(0, 400) } },
  required: ["text"],
  additionalProperties: false,
});
export const agentOutputSchema = {
  type: "object",
  required: ["answer", "model"],
  properties: { answer: { type: "string", minLength: 1, maxLength: MAX_ANSWER_CHARS }, model: { type: "string" } },
};

const modelSettings = {
  host: z.string().trim().default(DEFAULT_HOST),
  model: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[\w.:/-]+$/, "model may only contain letters, numbers and . : / _ -"),
  systemPrompt: z.string().trim().min(1, "write a system prompt").max(MAX_PROMPT_CHARS, `system prompt can be at most ${MAX_PROMPT_CHARS} characters`),
  apiKey: z
    .string()
    .trim()
    .max(500)
    .optional()
    .transform((k) => k || undefined),
  /** Use a key this wallet already saved (for the same host) instead of pasting it. */
  keyFrom: keyRef.optional(),
};

const agentForm = z.object({
  id: z
    .string()
    .regex(/^[a-z0-9-]{2,64}$/)
    .optional(),
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().min(10, "describe what the agent is good for (at least 10 characters); buyer agents read it").max(400),
  price: z
    .string()
    .regex(/^\d+$/, `price is in base units of ${ASSET_SYMBOL}`)
    .refine((p) => BigInt(p) > 0n && BigInt(p) <= MAX_PRICE_UNITS, `price must be > 0 and at most ${fromUnits(MAX_PRICE_UNITS)} ${ASSET_SYMBOL}`),
  ...modelSettings,
});

/**
 * A model host must be a public https URL, checked again on every call (DNS can change). It is an OpenAI-compatible API
 * root: a bare origin is an Ollama server (the client adds /v1), and a path is kept as given, so providers whose API lives
 * elsewhere work too (Groq /openai/v1, OpenRouter /api/v1, Gemini /v1beta/openai). A pasted ".../chat/completions" is
 * trimmed back to the root.
 */
export async function checkHost(raw: string): Promise<string> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new HostedError("host must be a URL like https://api.openai.com/v1");
  }
  if (url.protocol !== "https:") throw new HostedError("host must use https");
  if (url.username || url.password) throw new HostedError("host must not contain a username or password; put the key in the API key field");
  if (url.search || url.hash) throw new HostedError("host must not have a query string or fragment");
  const path = url.pathname.replace(/\/+$/, "").replace(/\/chat\/completions$/, "");
  if (path.length > 100 || !/^(\/[\w.-]+)*$/.test(path)) throw new HostedError("host path may only contain letters, numbers and . _ - separated by /");
  const blocked = await endpointBlockedReason(url.origin, false);
  if (blocked) throw new HostedError(`host not allowed: ${blocked.replace("endpoint", "host")}`);
  return url.origin + path;
}

const redact = (text: string, secret: string) => (secret ? text.split(secret).join("***") : text);

/** One model call with the seller's settings. Throws ServiceError so a failed call is never charged. */
export async function askModel(
  a: Pick<HostedAgent, "host" | "model" | "systemPrompt" | "apiKeyEnc">,
  text: string,
): Promise<{ answer: string; model: string }> {
  try {
    await checkHost(a.host);
  } catch (err: any) {
    throw new ServiceError(`seller's model host is not allowed: ${err.message}`, 502);
  }
  let apiKey = "";
  try {
    apiKey = a.apiKeyEnc ? decryptSecret(a.apiKeyEnc) : "";
  } catch (err) {
    throw new ServiceError(
      err instanceof SecretsError ? "seller's API key cannot be read; the seller must save it again" : "seller's API key cannot be read",
      502,
    );
  }
  let answer: string;
  try {
    answer = await chat(
      [
        { role: "system", content: a.systemPrompt },
        { role: "user", content: text },
      ],
      { host: a.host, apiKey, model: a.model, timeoutMs: CALL_TIMEOUT_MS, temperature: 0.2 },
    );
  } catch (err: any) {
    throw new ServiceError(`model unavailable: ${redact(String(err?.message ?? err), apiKey).slice(0, 200)}`, 502);
  }
  return { answer: answer.slice(0, MAX_ANSWER_CHARS), model: a.model };
}

/** POST /sellers/u/:id/ask: the paid x402 route of one hosted agent, built from its stored settings on every request. */
export async function hostedRoute(c: Context) {
  const id = c.req.param("id") ?? "";
  const service = getService(id);
  const agent = getHosted(id);
  if (!service || !agent || service.owner !== walletOwner(agent.owner)) return c.json({ error: "no such agent" }, 404);
  if (service.paused && (c.req.header("PAYMENT-SIGNATURE") ?? c.req.header("X-PAYMENT"))) return pausedRefusal(c);
  const route = paidRoute<{ text: string }, { answer: string; model: string }>({
    seller: id,
    description: service.description,
    price: BigInt(service.price),
    payTo: service.payTo,
    inputSchema: service.inputSchema,
    outputSchema: service.outputSchema,
    handler: (input) => askModel(agent, input.text),
  });
  return route(c);
}

/** Creates or updates the signed-in wallet's LLM agent listing. */
export async function saveAgent(raw: unknown, wallet: string): Promise<{ service: Service; hasKey: boolean }> {
  if (!secretsConfigured()) throw new HostedError("this server has no SECRETS_KEY, so it cannot store API keys yet", 503);
  const f = agentForm.parse(raw);
  const host = await checkHost(f.host);
  const id = f.id ?? slug(f.name);
  const owner = walletOwner(wallet);
  const existing = getService(id);
  const previous = existing?.owner === owner ? getHosted(id) : undefined;
  if (existing?.owner === owner && !previous) throw new HostedError(`"${id}" is already one of your custom-endpoint listings; choose another name`, 409);

  // A saved key belongs to the provider it was saved for: moving to another host needs that host's key.
  let apiKeyEnc = previous?.host === host ? previous.apiKeyEnc : null;
  if (f.keyFrom) apiKeyEnc = keyFromRef(wallet, f.keyFrom, host);
  if (f.apiKey) apiKeyEnc = encryptSecret(f.apiKey);
  if (needsOllamaKey(host, apiKeyEnc)) throw new HostedError(OLLAMA_KEY_MISSING);

  const service = registerForWallet(
    {
      id,
      name: f.name,
      category: "inference",
      endpoint: `${config.publicBaseUrl}/sellers/u/${id}/ask`,
      method: "POST",
      price: f.price,
      description: f.description,
      inputSchema: agentInputSchema(f.description),
      outputSchema: agentOutputSchema,
    },
    wallet,
  );
  db.prepare(
    `INSERT INTO hosted_sellers (service_id, owner, host, model, system_prompt, api_key_enc) VALUES (?,?,?,?,?,?)
     ON CONFLICT(service_id) DO UPDATE SET host=excluded.host, model=excluded.model, system_prompt=excluded.system_prompt, api_key_enc=excluded.api_key_enc`,
  ).run(service.id, wallet.toLowerCase(), host, f.model, f.systemPrompt, apiKeyEnc);
  return { service, hasKey: Boolean(apiKeyEnc) };
}

const testForm = z.object({ id: z.string().optional(), text: z.string().trim().min(1).max(MAX_TEXT_CHARS), ...modelSettings });
const TEST_LIMIT = 20;
const TEST_WINDOW_MS = 3_600_000;
const testLog = new Map<string, number[]>();

/** Free, owner-only trial run of the settings in the form (nothing is listed or paid). Rate-limited per wallet. */
export async function testAgent(raw: unknown, wallet: string, now = Date.now()): Promise<{ answer: string; model: string; ms: number }> {
  if (!secretsConfigured()) throw new HostedError("this server has no SECRETS_KEY, so it cannot handle API keys yet", 503);
  const f = testForm.parse(raw);
  const recent = (testLog.get(wallet) ?? []).filter((t) => now - t < TEST_WINDOW_MS);
  if (recent.length >= TEST_LIMIT) throw new HostedError(`at most ${TEST_LIMIT} test calls per hour`, 429);
  testLog.set(wallet, [...recent, now]);

  const host = await checkHost(f.host);
  const stored = f.id && getService(f.id)?.owner === walletOwner(wallet) ? getHosted(f.id) : undefined;
  const apiKeyEnc = f.apiKey
    ? encryptSecret(f.apiKey)
    : f.keyFrom
      ? keyFromRef(wallet, f.keyFrom, host)
      : stored?.host === host
        ? stored.apiKeyEnc
        : null;
  if (needsOllamaKey(host, apiKeyEnc)) throw new HostedError(OLLAMA_KEY_MISSING);
  const started = Date.now();
  try {
    const out = await askModel({ host, model: f.model, systemPrompt: f.systemPrompt, apiKeyEnc }, f.text);
    return { ...out, ms: Date.now() - started };
  } catch (err) {
    if (err instanceof ServiceError) throw new HostedError(err.message.replace(/^model unavailable: /, "The model host answered with an error: "), 502);
    throw err;
  }
}
