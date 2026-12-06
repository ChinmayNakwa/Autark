import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { acquireLease } from "../src/leader.js";
import { db } from "../src/db.js";
import { clearProbeCache, metrics, metricsText, probe, readiness, readyz } from "../src/http/ready.js";
import { workerHealth, workerTick } from "../src/workers.js";

const up = (async () => new Response("{}", { status: 200 })) as unknown as typeof fetch;
const down = (async () => {
  throw new Error("ECONNREFUSED");
}) as unknown as typeof fetch;

beforeEach(() => clearProbeCache());
afterEach(() => vi.restoreAllMocks());

describe("probe", () => {
  it("reports an answering service as ok, and any answer below 500 counts", async () => {
    const r = await probe("x", "http://a.test", (async () => new Response("", { status: 404 })) as unknown as typeof fetch);
    expect(r).toMatchObject({ ok: true, status: 404 });
  });
  it("reports 5xx and network errors as not ok, without leaking the error text", async () => {
    expect((await probe("a", "http://a.test", (async () => new Response("", { status: 503 })) as unknown as typeof fetch)).ok).toBe(false);
    const r = await probe("b", "http://b.test", down);
    expect(r).toMatchObject({ ok: false, error: "unreachable" });
  });
  it("caches an answer briefly so a poll does not hammer the service", async () => {
    const f = vi.fn(up);
    await probe("c", "http://c.test", f, 1000);
    await probe("c", "http://c.test", f, 2000);
    expect(f).toHaveBeenCalledTimes(1);
    await probe("c", "http://c.test", f, 1000 + 16_000);
    expect(f).toHaveBeenCalledTimes(2);
  });
});

describe("workerHealth", () => {
  it("marks a worker stalled after three missed intervals, and leaves unknown workers alone", () => {
    workerTick("resolver");
    workerTick("custom");
    const now = Date.now();
    expect(workerHealth(now + 20_000, { resolver: 15_000 }).resolver.stalled).toBe(false);
    expect(workerHealth(now + 50_000, { resolver: 15_000 }).resolver.stalled).toBe(true);
    expect(workerHealth(now + 9_999_999, { resolver: 15_000 }).custom.stalled).toBe(false);
  });
});

describe("readiness", () => {
  it("is ok when the database and both dependencies answer", async () => {
    const r = await readiness(up);
    expect(r.httpStatus).toBe(200);
    expect(r.body.status).toBe("ok");
    expect(r.body.database.schemaVersion).toBeGreaterThan(0);
  });

  it("is degraded, not failed, when an outside service is down: a restart would not help", async () => {
    const r = await readiness(down);
    expect(r.httpStatus).toBe(200);
    expect(r.body.status).toBe("degraded");
    expect(r.body.problems).toEqual(expect.arrayContaining(["mirror node not answering", "payment facilitator not answering"]));
  });

  it("is down (503) when the database cannot answer", async () => {
    vi.spyOn(db, "prepare").mockImplementation(() => {
      throw new Error("malformed");
    });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const r = await readiness(up);
    expect(r.httpStatus).toBe(503);
    expect(r.body.status).toBe("down");
  });

  it("says who holds the workers lease", async () => {
    expect((await readiness(up)).body.leader.workersLease).toBe("free");
    acquireLease("workers", "someone-else", Date.now(), 60_000);
    expect((await readiness(up)).body.leader.workersLease).toBe("another process");
  });

  it("serves JSON on /readyz", async () => {
    vi.stubGlobal("fetch", up);
    const res = await new Hono().get("/readyz", readyz).request("/readyz");
    expect(res.status).toBe(200);
    expect((await res.json()).status).toBeDefined();
    vi.unstubAllGlobals();
  });
});

describe("metrics", () => {
  it("renders Prometheus text with workers, lease, ledger and schema", () => {
    workerTick("resolver");
    db.prepare("INSERT INTO ledger (ts,buyer,seller,service_name,endpoint,listed,status) VALUES ('2020-01-01T00:00:00Z','b','s','n','e','1','unconfirmed')").run();
    const t = metricsText();
    expect(t).toMatch(/# TYPE autark_worker_ok gauge/);
    expect(t).toMatch(/autark_worker_ok\{worker="resolver"\} 1/);
    expect(t).toMatch(/autark_ledger_rows\{status="unconfirmed"\} 1/);
    expect(t).toMatch(/autark_ledger_unconfirmed_oldest_age_seconds [1-9]\d+/);
    expect(t).toMatch(/autark_schema_version \d+/);
  });

  it("needs the admin token", async () => {
    const app = new Hono().get("/metrics", metrics);
    expect((await app.request("/metrics")).status).toBe(401);
    expect((await app.request("/metrics", { headers: { "x-admin-token": "wrong-token-xxxxx" } })).status).toBe(401);
    const ok = await app.request("/metrics", { headers: { "x-admin-token": "test-admin-token" } });
    expect(ok.status).toBe(200);
    expect(await ok.text()).toMatch(/autark_uptime_seconds/);
  });
});
