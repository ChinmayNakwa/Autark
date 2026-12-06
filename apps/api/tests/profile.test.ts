import { beforeEach, describe, expect, it } from "vitest";
import { createSession } from "../src/auth/session.js";
import { db } from "../src/db.js";
import { SESSION_COOKIE } from "../src/http/cors.js";

const { registry } = await import("../src/registry/routes.js");

const ME = "0x1111111111111111111111111111111111111111";
const OTHER = "0x2222222222222222222222222222222222222222";
const as = (u: string) => ({ cookie: `${SESSION_COOKIE}=${createSession(u).token}`, "content-type": "application/json" });
const put = (body: unknown, user = ME) => registry.request("/mine/profile", { method: "PUT", headers: as(user), body: JSON.stringify(body) });
const service = (id: string, owner: string, paused = false) =>
  db
    .prepare(
      `INSERT INTO services (id,name,category,endpoint,method,price,network,asset,pay_to,input_schema,output_schema,description,owner,paused_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(id, id, "data", "http://x.test", "GET", "1000", "hedera:testnet", "0.0.0", "0.0.1", "{}", "{}", "", owner, paused ? "2026-12-01" : null);

beforeEach(() => {
  db.exec("DELETE FROM firm_profiles; DELETE FROM sales; DELETE FROM users; DELETE FROM sessions; DELETE FROM services WHERE owner LIKE 'wallet:%'");
  db.prepare("INSERT INTO users (address, agent_account_id) VALUES (?, ?)").run(ME, "0.0.5001");
});

describe("a firm's public page", () => {
  it("is for signed-in owners to set up, and private until switched on", async () => {
    expect((await registry.request("/mine/profile", { method: "PUT", body: "{}" })).status).toBe(401);
    expect((await put({ slug: "acme", name: "Acme", isPublic: false })).status).toBe(200);
    expect((await registry.request("/firms/acme")).status).toBe(404);
    expect((await registry.request("/firms")).status).toBe(200);
    expect(((await (await registry.request("/firms")).json()) as any).firms.map((f: any) => f.slug)).not.toContain("acme");
    await put({ slug: "acme", name: "Acme", isPublic: true });
    expect((await registry.request("/firms/acme")).status).toBe(200);
  });

  it("shows live agents and a sales record, and nothing about the wallet", async () => {
    service("acme-feed", `wallet:${ME}`);
    service("acme-old", `wallet:${ME}`, true);
    await put({ slug: "acme", name: "Acme", isPublic: true });
    const text = await (await registry.request("/firms/acme")).text();
    const body = JSON.parse(text);
    expect(body.agents.map((a: any) => a.id)).toEqual(["acme-feed"]);
    expect(body.totals).toMatchObject({ agents: 1, sales: 0 });
    for (const secret of [ME, "0.0.5001", "balance", "limit", "agent_account", "dca"]) expect(text.toLowerCase()).not.toContain(secret.toLowerCase());
  });

  it("keeps handles unique, valid and unreserved", async () => {
    await put({ slug: "acme", name: "Acme", isPublic: true });
    expect((await put({ slug: "acme", name: "Copy", isPublic: true }, OTHER)).status).toBe(409);
    expect((await put({ slug: "autark", name: "Fake", isPublic: true }, OTHER)).status).toBe(409);
    expect((await put({ slug: "-bad-", name: "Bad", isPublic: true }, OTHER)).status).toBe(400);
    expect((await put({ slug: "ok-name", name: "", isPublic: true }, OTHER)).status).toBe(400);
    expect((await put({ slug: "acme", name: "Acme 2", isPublic: true })).status).toBe(200);
  });

  it("always has Autark's own firm, built from the built-in listings", async () => {
    const res = await registry.request("/firms/autark");
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).name).toBe("Autark");
    expect(((await (await registry.request("/firms")).json()) as any).firms[0].slug).toBe("autark");
  });
});
