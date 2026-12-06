import { beforeEach, describe, expect, it } from "vitest";

// ENS settings are read when the config loads, so they are set before anything is imported.
process.env.ENS_PARENT_NAME = "autark.eth";
process.env.SEPOLIA_RPC = "http://rpc.test";
process.env.ENS_RESOLVER = "0x3845FF1E969Bf67a2753BD3D6C60A21F59202311";
process.env.ENS_ADMIN_KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
process.env.PUBLIC_BASE_URL = "https://api.test";

const { createSession } = await import("../src/auth/session.js");
const { db } = await import("../src/db.js");
const { SESSION_COOKIE } = await import("../src/http/cors.js");
const { setFleetWriter } = await import("../src/fleet/ensWrite.js");
const { registry } = await import("../src/registry/routes.js");
const { decodeFunctionData } = await import("viem");
const { permissionedResolverAbi } = await import("@autark/ens");

const ME = "0x1111111111111111111111111111111111111111";
const as = (u: string) => ({ cookie: `${SESSION_COOKIE}=${createSession(u).token}`, "content-type": "application/json" });
const put = (body: unknown, user = ME) => registry.request("/mine/profile", { method: "PUT", headers: as(user), body: JSON.stringify(body) });
const claim = (user = ME) => registry.request("/mine/ens/claim", { method: "POST", headers: as(user) });

let writes: { calls: string[]; what: string }[] = [];
beforeEach(() => {
  db.exec("DELETE FROM firm_profiles; DELETE FROM firm_ens; DELETE FROM users; DELETE FROM sessions");
  writes = [];
  setFleetWriter(async (calls, what) => {
    writes.push({ calls, what });
    return "0xabc" as `0x${string}`;
  });
});

describe("a firm's own ENS name", () => {
  it("is claimed once the page is public: one platform transaction of text records, and no role is ever granted", async () => {
    await put({ slug: "acme", name: "Acme", isPublic: true });
    const res = await claim();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ claimed: true, name: "acme.autark.eth" });
    expect(writes).toHaveLength(1);
    const fns = writes[0]!.calls.map((c) => decodeFunctionData({ abi: permissionedResolverAbi, data: c as `0x${string}` }).functionName);
    expect(fns.length).toBeGreaterThan(0);
    expect(new Set(fns)).toEqual(new Set(["setText"]));
  });

  it("needs a public page, and writes nothing otherwise", async () => {
    await put({ slug: "acme", name: "Acme", isPublic: false });
    expect((await claim()).status).toBe(400);
    expect(writes).toHaveLength(0);
  });

  it("is claimed only once, and a second claim writes nothing", async () => {
    await put({ slug: "acme", name: "Acme", isPublic: true });
    await claim();
    expect((await claim()).status).toBe(200);
    expect(writes).toHaveLength(1);
  });

  it("refreshes its records from the platform, at most once per cooldown", async () => {
    await put({ slug: "acme", name: "Acme", isPublic: true });
    expect((await registry.request("/mine/ens/refresh", { method: "POST", headers: as(ME) })).status).toBe(409);
    await claim();
    expect((await registry.request("/mine/ens/refresh", { method: "POST", headers: as(ME) })).status).toBe(409);
    db.prepare("UPDATE firm_ens SET claimed_at = '2020-01-01T00:00:00.000Z'").run();
    const ok = await registry.request("/mine/ens/refresh", { method: "POST", headers: as(ME) });
    expect(ok.status).toBe(200);
    expect(writes.at(-1)!.what).toBe("refresh acme.autark.eth");
    expect((await registry.request("/mine/ens/refresh", { method: "POST", headers: as(ME) })).status).toBe(409);
  });

  it("refuses a handle that is one of Autark's own fleet names", async () => {
    for (const slug of ["desk", "cfo", "city", "desk-2"]) expect((await put({ slug, name: "x", isPublic: true })).status).toBe(409);
  });

  it("is for signed-in users only", async () => {
    expect((await registry.request("/mine/ens/claim", { method: "POST" })).status).toBe(401);
  });
});
