import { beforeEach, describe, expect, it } from "vitest";
import { db } from "../src/db.js";
import { upsertService } from "../src/registry/store.js";
import { OTHER, service } from "./helpers.js";

const { registry } = await import("../src/registry/routes.js");

beforeEach(() => {
  db.exec("DELETE FROM services; DELETE FROM ledger");
  upsertService(service({ id: "fx-a", name: "fx-a", price: "1000" }));
  upsertService(service({ id: "fx-b", name: "fx-b", price: "2000", payTo: OTHER }));
});

describe("GET /compare", () => {
  it("answers with plain JSON for every seller in the category, stake included", async () => {
    const res = await registry.request("/compare?category=data&selected=fx-b");
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.candidates.map((c: any) => c.id)).toEqual(["fx-a", "fx-b"]);
    expect(body.candidates[0].stake).toEqual({ staked: "0", unlockAt: null, slashable: false, locked: false });
    expect(body.selection).toMatchObject({ id: "fx-b", rank: 2 });
  });
});
