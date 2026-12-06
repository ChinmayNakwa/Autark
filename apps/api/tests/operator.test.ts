import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ensOwner, setEnsOwnerForTest } from "../src/auth/ensOwner.js";
import { requireOperator, decidedBy } from "../src/auth/operator.js";
import { auth } from "../src/auth/routes.js";
import { createSession } from "../src/auth/session.js";
import { SESSION_COOKIE } from "../src/http/cors.js";

const OWNER = "0x1111111111111111111111111111111111111111";
const HEDERA_OWNER = "0.0.1234";
const STRANGER = "0x2222222222222222222222222222222222222222";

const app = new Hono().post("/act", async (c) => requireOperator(c) ?? c.json({ by: decidedBy(c, "someone else", "script") }));
const as = (address: string) => ({ cookie: `${SESSION_COOKIE}=${createSession(address).token}` });
const act = (headers: Record<string, string> = {}) => app.request("/act", { method: "POST", headers });

// The list is typed with mixed case and spaces, as a person would paste it.
beforeAll(() => {
  process.env.OWNER_WALLETS = ` ${OWNER.toUpperCase().replace("0X", "0x")}, ${HEDERA_OWNER} `;
});
afterAll(() => void delete process.env.OWNER_WALLETS);

describe("who may act as the operator", () => {
  it("lets an owner wallet in, and records that wallet whatever name the request claims", async () => {
    for (const owner of [OWNER, HEDERA_OWNER]) {
      const res = await act(as(owner));
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ by: owner });
    }
  });

  it("refuses a visitor, a signed-in stranger and an unknown session", async () => {
    expect((await act()).status).toBe(401);
    expect((await act(as(STRANGER))).status).toBe(403);
    expect((await act({ cookie: `${SESSION_COOKIE}=${"0".repeat(64)}` })).status).toBe(401);
  });

  it("still takes the script token, and refuses a wrong one", async () => {
    expect((await act({ "x-admin-token": "test-admin-token" })).status).toBe(200);
    expect((await act({ "x-admin-token": "test-admin-tokeX" })).status).toBe(401);
    expect((await act({ ...as(STRANGER), "x-admin-token": "nope" })).status).toBe(401);
  });

  it("tells the web app whether the signed-in wallet is an owner", async () => {
    const me = async (headers: Record<string, string>) => (await auth.request("/me", { headers })).json();
    expect(await me(as(OWNER))).toEqual({ address: OWNER, operator: true });
    expect(await me(as(STRANGER))).toEqual({ address: STRANGER, operator: false });
    expect(await me({})).toEqual({ address: null, operator: false });
  });
});

describe("the owner of the fleet's ENS name", () => {
  const ENS_OWNER = "0x4F3de482EB1d10ee083fa9319be8567bB5Bfb7Ce";
  beforeAll(() => {
    delete process.env.OWNER_WALLETS;
    setEnsOwnerForTest(ENS_OWNER);
  });
  afterAll(() => setEnsOwnerForTest(null));

  it("acts as the operator with no wallet listed in the env, whatever the case, and a stranger cannot", async () => {
    expect((await act(as(ENS_OWNER))).status).toBe(200);
    expect((await act(as(ENS_OWNER.toLowerCase()))).status).toBe(200);
    expect((await act(as(STRANGER))).status).toBe(403);
  });

  it("is reported to the web app as an operator", async () => {
    const me = await (await auth.request("/me", { headers: as(ENS_OWNER) })).json();
    expect(me).toEqual({ address: ENS_OWNER.toLowerCase(), operator: true });
  });

  it("stops being an owner when the chain no longer names it", async () => {
    setEnsOwnerForTest("0x3333333333333333333333333333333333333333");
    expect((await act(as(ENS_OWNER))).status).toBe(403);
    setEnsOwnerForTest(ENS_OWNER);
  });

  it("forgets an owner that has not been confirmed for 30 minutes", () => {
    expect(ensOwner(Date.now() + 29 * 60_000)).toBe(ENS_OWNER.toLowerCase());
    expect(ensOwner(Date.now() + 31 * 60_000)).toBeNull();
  });
});
