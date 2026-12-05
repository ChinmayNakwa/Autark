import { TxAction } from "@bloxchain/sdk";
import { encodeErrorResult, parseAbi, toFunctionSelector } from "viem";
import { describe, expect, it } from "vitest";
import { dnsEncode } from "@autark/ens";
import { governanceRoutes } from "../src/fleet/routes.js";
import { dnsDecode, innerRevertName } from "../src/warden/account.js";
import { FUNCTIONS, GRANTS, SET_ADDRESS, SET_TEXT, WARDEN_TEXT_KEYS, grantBitmap, verdictOf } from "../src/warden/policy.js";

const SIGN = [TxAction.SIGN_META_REQUEST_AND_APPROVE, TxAction.SIGN_META_APPROVE, TxAction.SIGN_META_CANCEL];
const EXEC = [TxAction.EXECUTE_META_REQUEST_AND_APPROVE, TxAction.EXECUTE_META_APPROVE, TxAction.EXECUTE_META_CANCEL];

describe("the Warden's policy", () => {
  it("guards the resolver's own setters", () => {
    expect(SET_TEXT).toBe(toFunctionSelector("function setText(bytes,string,string)"));
    expect(SET_ADDRESS).toBe(toFunctionSelector("function setAddress(bytes,uint256,bytes)"));
  });

  it("gives a payee change no request-and-approve path, so it can never skip review", () => {
    const payee = FUNCTIONS.find((f) => f.selector === SET_ADDRESS)!;
    expect(payee.actions).not.toContain(TxAction.SIGN_META_REQUEST_AND_APPROVE);
    expect(payee.actions).not.toContain(TxAction.EXECUTE_META_REQUEST_AND_APPROVE);
    expect(GRANTS.filter((g) => g.selector === SET_ADDRESS && g.roleName === "FLEET_AGENT").flatMap((g) => g.actions)).toEqual([TxAction.EXECUTE_TIME_DELAY_REQUEST]);
  });

  it("never gives one role both halves of a meta-transaction on one selector (Bloxchain refuses that grant)", () => {
    for (const g of GRANTS) expect(g.actions.some((a) => SIGN.includes(a as any)) && g.actions.some((a) => EXEC.includes(a as any))).toBe(false);
  });

  it("only grants actions the function supports, and the bitmap matches", () => {
    for (const g of GRANTS.filter((x) => !x.builtin)) {
      const f = FUNCTIONS.find((x) => x.selector === g.selector)!;
      for (const a of g.actions) expect(f.actions).toContain(a);
      expect(grantBitmap(g)).toBe(g.actions.reduce((m, a) => m | (1 << a), 0));
    }
  });

  it("keeps the fleet list out of the Warden's reach", () => {
    expect(WARDEN_TEXT_KEYS).not.toContain("agent-fleet");
  });

  it("reads a record's status as a verdict", () => {
    expect(verdictOf({ status: "completed" })).toBe("allowed");
    expect(verdictOf({ status: "pending" })).toBe("held");
    expect(verdictOf({ status: "cancelled" })).toBe("rejected");
    expect(verdictOf({ status: "failed" })).toBe("rejected");
  });
});

describe("reading the account's records", () => {
  it("turns a DNS-encoded name back into a dotted one", () => {
    expect(dnsDecode(dnsEncode("fx.autark.eth"))).toBe("fx.autark.eth");
  });

  it("names the resolver's refusal inside a failed record, and says when there is nothing to name", () => {
    const data = encodeErrorResult({
      abi: parseAbi(["error EACUnauthorizedAccountRoles(uint256 resource, uint256 roleBitmap, address account)"]),
      errorName: "EACUnauthorizedAccountRoles",
      args: [1n, 16n, "0x50b6C87848697056736b38712C84C3fFc1df3576"],
    });
    expect(innerRevertName(data)).toMatch(/^EACUnauthorizedAccountRoles\(1, 16, 0x50b6/);
    expect(innerRevertName("0x")).toMatch(/out of gas/);
  });
});

describe("the Warden's routes", () => {
  it("decisions need the admin token, and a txId that is a number", async () => {
    const res = await governanceRoutes.request("/warden/7/cancel", { method: "POST" });
    expect(res.status).toBe(401);
    const bad = await governanceRoutes.request("/warden/seven/cancel", { method: "POST", headers: { "x-admin-token": "test-admin-token" } });
    expect(bad.status).toBe(400);
  });

  it("reports itself off when it is not set up", async () => {
    const view = await (await governanceRoutes.request("/warden")).json();
    expect(view).toMatchObject({ enabled: false, pending: [], textKeys: [...WARDEN_TEXT_KEYS] });
    expect(view.rules.map((r: { outcome: string }) => r.outcome)).toEqual(["allowed", "held", "rejected", "rejected", "rejected"]);
  });
});
