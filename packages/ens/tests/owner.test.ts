import { describe, expect, it } from "vitest";
import { ownerOfEthName } from "../src/index.js";

const OWNER = "0x4F3de482EB1d10ee083fa9319be8567bB5Bfb7Ce";
const NOW = Date.parse("2026-12-06T00:00:00Z");

/** A registry that knows one name. Records which functions were asked, and with what. */
function registry(opts: { expiry: number; owner?: string; token?: bigint }) {
  const calls: string[] = [];
  return {
    calls,
    client: {
      readContract: async ({ functionName, args }: { functionName: string; args: readonly unknown[] }) => {
        calls.push(`${functionName}(${String(args[0])})`);
        if (functionName === "getExpiry") return BigInt(opts.expiry);
        if (functionName === "getTokenId") return opts.token ?? 77n;
        if (functionName === "ownerOf") return args[0] === (opts.token ?? 77n) ? (opts.owner ?? OWNER) : "0x0000000000000000000000000000000000000000";
        throw new Error(functionName);
      },
    } as never,
  };
}

describe("ownerOfEthName", () => {
  it("returns the holder of the registry token, asked by token id and not by label hash", async () => {
    const { client, calls } = registry({ expiry: NOW / 1000 + 1000 });
    expect(await ownerOfEthName(client, "autark.eth", NOW)).toEqual({ owner: OWNER, expiresAt: NOW / 1000 + 1000 });
    expect(calls[2]).toBe("ownerOf(77)");
  });

  it("is case-insensitive about the name", async () => {
    const { client } = registry({ expiry: NOW / 1000 + 1000 });
    expect((await ownerOfEthName(client, "AUTARK.eth", NOW))?.owner).toBe(OWNER);
  });

  it("returns null for an expired name, an unregistered one and a burned token", async () => {
    expect(await ownerOfEthName(registry({ expiry: NOW / 1000 - 1 }).client, "autark.eth", NOW)).toBeNull();
    expect(await ownerOfEthName(registry({ expiry: 0 }).client, "autark.eth", NOW)).toBeNull();
    expect(await ownerOfEthName(registry({ expiry: NOW / 1000 + 1000, owner: "0x0000000000000000000000000000000000000000" }).client, "autark.eth", NOW)).toBeNull();
  });

  it("returns null, without asking the chain, for names that are not <label>.eth", async () => {
    const { client, calls } = registry({ expiry: NOW / 1000 + 1000 });
    for (const name of ["", "eth", "fx.autark.eth", "autark.com", "not a name.eth"]) expect(await ownerOfEthName(client, name, NOW)).toBeNull();
    expect(calls).toEqual([]);
  });
});
