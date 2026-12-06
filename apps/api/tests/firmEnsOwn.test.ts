import { beforeEach, describe, expect, it } from "vitest";

// With a sub-registry configured, a firm's name is a label of its own with a resolver of its own.
process.env.ENS_PARENT_NAME = "autark.eth";
process.env.SEPOLIA_RPC = "http://rpc.test";
process.env.ENS_RESOLVER = "0x3845FF1E969Bf67a2753BD3D6C60A21F59202311";
process.env.ENS_SUBREGISTRY = "0x7e1ca7767323048503f6c3447e2946aac315d2be";
process.env.ENS_ADMIN_KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
process.env.PUBLIC_BASE_URL = "https://api.test";

const { createSession } = await import("../src/auth/session.js");
const { db } = await import("../src/db.js");
const { SESSION_COOKIE } = await import("../src/http/cors.js");
const { setFleetWriter } = await import("../src/fleet/ensWrite.js");
const { setFirmChain } = await import("../src/firm/ensChain.js");
const { registry } = await import("../src/registry/routes.js");

const ME = "0x1111111111111111111111111111111111111111";
const as = (u: string) => ({ cookie: `${SESSION_COOKIE}=${createSession(u).token}`, "content-type": "application/json" });
const put = (body: unknown) => registry.request("/mine/profile", { method: "PUT", headers: as(ME), body: JSON.stringify(body) });

let log: string[] = [];
beforeEach(() => {
  db.exec("DELETE FROM firm_profiles; DELETE FROM firm_ens; DELETE FROM users; DELETE FROM sessions");
  log = [];
  setFleetWriter(async () => {
    log.push("FLEET");
    return "0xdead" as `0x${string}`;
  });
  setFirmChain({
    provision: async (label, name, owner) => {
      log.push(`provision ${label} ${name} ${owner}`);
      return { resolver: "0x00000000000000000000000000000000000000aa", tx: "0x01" };
    },
    write: async (resolver, calls, what) => {
      log.push(`write ${resolver} ${calls.length} ${what}`);
      return "0x02" as `0x${string}`;
    },
  });
});

describe("a firm's name with its own resolver", () => {
  it("is provisioned for the user's wallet, written on that resolver, and never touches the fleet resolver", async () => {
    await put({ slug: "acme", name: "Acme", isPublic: true });
    const res = await registry.request("/mine/ens/claim", { method: "POST", headers: as(ME) });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ claimed: true, name: "acme.autark.eth", resolver: "0x00000000000000000000000000000000000000aa" });
    expect(log[0]).toBe(`provision acme acme.autark.eth ${ME}`);
    expect(log[1]).toMatch(/^write 0x0+aa \d+ claim acme.autark.eth$/);
    expect(log).not.toContain("FLEET");
  });

  it("refreshes through the same resolver", async () => {
    await put({ slug: "acme", name: "Acme", isPublic: true });
    await registry.request("/mine/ens/claim", { method: "POST", headers: as(ME) });
    db.prepare("UPDATE firm_ens SET claimed_at = '2020-01-01T00:00:00.000Z'").run();
    expect((await registry.request("/mine/ens/refresh", { method: "POST", headers: as(ME) })).status).toBe(200);
    expect(log.at(-1)).toMatch(/^write 0x0+aa \d+ refresh acme.autark.eth$/);
    expect(log).not.toContain("FLEET");
  });
});
