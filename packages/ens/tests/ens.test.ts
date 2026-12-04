import { type Hex, decodeFunctionData, encodeFunctionResult } from "viem";
import { namehash } from "viem/ens";
import { describe, expect, it } from "vitest";
import {
  type AgentContext,
  ALL_RESOLVER_ROLES,
  agentRecords,
  coinTypeForChain,
  decodeErc7930List,
  dnsEncode,
  erc7930,
  evmToHedera,
  hederaToEvm,
  listFleet,
  parseContext,
  paymentPreference,
  permissionedResolverAbi,
  recordCalls,
  resolveAgent,
} from "../src/index.js";

describe("encodings", () => {
  it("ENSIP-11 coin type for Hedera (296 testnet, 295 mainnet)", () => {
    expect(coinTypeForChain(296)).toBe(2147483944n);
    expect(coinTypeForChain(295)).toBe(2147483943n);
    expect(coinTypeForChain(61)).toBe(2147483709n); // the ENSIP-11 page's own example
  });

  it("ERC-7930 matches the ENSIP-31 page's examples, and HBAR on chain 296 is a chain-only entry", () => {
    expect(erc7930(1, "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48")).toBe("0x00010000010114a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48");
    expect(erc7930(8453, "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913")).toBe("0x0001000002210514833589fcd6edb6e08f4c7c32d4f71b54bda02913");
    expect(erc7930(1)).toBe("0x00010000010100");
    expect(paymentPreference("hedera:testnet", "0.0.0")).toBe("0x0001000002012800");
    expect(paymentPreference("hedera:testnet", "0.0.429274")).toBe(`0x0001000002012814${"0".repeat(32)}00068cda`);
  });

  it("decodes concatenated entries and rejects a truncated one", () => {
    const record = "0x00010000010114a0b86991c6218b36c1d19d4a2e9eb0ce3606eb480001000002210514833589fcd6edb6e08f4c7c32d4f71b54bda0291300010000010100";
    expect(decodeErc7930List(record)).toEqual([
      { chainType: 0, chainId: 1, address: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48" },
      { chainType: 0, chainId: 8453, address: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913" },
      { chainType: 0, chainId: 1, address: null },
    ]);
    expect(() => decodeErc7930List("0x000100000101144a0b")).toThrow(/truncated/);
  });

  it("Hedera accounts round-trip through their long-zero EVM address; an alias does not", () => {
    expect(hederaToEvm("0.0.11710369").toLowerCase()).toBe("0x0000000000000000000000000000000000b2afa1");
    expect(evmToHedera(hederaToEvm("0.0.11710369"))).toBe("0.0.11710369");
    expect(evmToHedera("0x26813776b52f42F91526b3022a5E3F5825EF44ad")).toBeNull();
    expect(() => hederaToEvm("0x12")).toThrow();
  });

  it("DNS-encodes names the way ENSv2 resolvers take them", () => {
    expect(dnsEncode("fx.autark.eth")).toBe("0x0266780661757461726b0365746800");
  });

  it("the fleet owner's grant covers every resolver role and its admin role", () => {
    expect(ALL_RESOLVER_ROLES & (1n << 4n)).toBe(1n << 4n); // SET_TEXT
    expect(ALL_RESOLVER_ROLES & (1n << 132n)).toBe(1n << 132n); // SET_TEXT_ADMIN
  });
});

const fx: AgentContext = {
  id: "fx-rates",
  name: "FX Pulse",
  description: "Live FX rates",
  category: "data",
  method: "GET",
  price: "1000",
  network: "hedera:testnet",
  asset: "0.0.0",
  payTo: "0.0.11710369",
  inputSchema: { type: "object" },
  outputSchema: { type: "object", required: ["rate"] },
};

/** A Universal Resolver answering from records written with recordCalls, like a PermissionedResolver would. */
function fakeEns() {
  const texts = new Map<string, string>();
  const addrs = new Map<string, Hex>();
  const data = new Map<string, Hex>();
  const nameOf = (dns: Hex) => {
    const b = Buffer.from(dns.slice(2), "hex");
    const labels: string[] = [];
    for (let i = 0; b[i]; i += b[i] + 1) labels.push(b.subarray(i + 1, i + 1 + b[i]).toString());
    return labels.join(".");
  };
  const write = (calls: Hex[]) => {
    for (const c of calls) {
      const { functionName, args } = decodeFunctionData({ abi: permissionedResolverAbi, data: c });
      const node = namehash(nameOf(args![0] as Hex));
      if (functionName === "setText") texts.set(`${node}|${args![1]}`, args![2] as string);
      if (functionName === "setAddress") addrs.set(`${node}|${args![1]}`, args![2] as Hex);
      if (functionName === "setData") data.set(`${node}|${args![1]}`, args![2] as Hex);
    }
  };
  const client = {
    readContract: async ({ args }: any) => {
      const call = decodeFunctionData({ abi: permissionedResolverAbi, data: args[1] });
      const [node, key] = call.args as [Hex, string | bigint];
      const k = `${node}|${key}`;
      const value =
        call.functionName === "text" ? (texts.get(k) ?? "") : call.functionName === "addr" ? (addrs.get(k) ?? "0x") : (data.get(k) ?? "0x");
      return [encodeFunctionResult({ abi: permissionedResolverAbi, functionName: call.functionName as "text", result: value as string }), "0x"];
    },
  };
  return { write, client: client as any };
}

describe("resolveAgent", () => {
  it("reads back what the fleet wrote, with no problems", async () => {
    const ens = fakeEns();
    ens.write(recordCalls("fx.autark.eth", agentRecords({ ...fx, endpoint: "https://autark.example/sellers/fx/rate" })));
    const a = await resolveAgent(ens.client, "fx.autark.eth");
    expect(a.problems).toEqual([]);
    expect(a).toMatchObject({ payTo: "0.0.11710369", endpoint: "https://autark.example/sellers/fx/rate", status: "active" });
    expect(a.context).toEqual(fx);
    expect(a.paymentPreference).toEqual([{ chainType: 0, chainId: 296, address: null }]);
  });

  it("a payment address that disagrees with agent-context makes the name unhireable", async () => {
    const ens = fakeEns();
    const r = agentRecords({ ...fx, endpoint: "https://x.example" });
    r.addresses[0].address = hederaToEvm("0.0.666");
    ens.write(recordCalls("fx.autark.eth", r));
    const a = await resolveAgent(ens.client, "fx.autark.eth");
    expect(a.payTo).toBe("0.0.666");
    expect(a.problems.join()).toMatch(/payment address is 0.0.666 but agent-context says 0.0.11710369/);
  });

  it("flags a paused agent, a wrong payment preference, and a name with no records", async () => {
    const ens = fakeEns();
    const r = agentRecords({ ...fx, endpoint: "https://x.example", status: "insolvent" });
    r.data["payment-preference"] = paymentPreference("hedera:testnet", "0.0.429274");
    ens.write(recordCalls("fx.autark.eth", r));
    const a = await resolveAgent(ens.client, "fx.autark.eth");
    expect(a.problems).toEqual(expect.arrayContaining(["status is insolvent", expect.stringMatching(/payment-preference does not include 0.0.0/)]));
    expect((await resolveAgent(ens.client, "nobody.autark.eth")).problems).toContain("no agent-context record");
  });

  it("lists the fleet from the parent's agent-fleet record, ignoring junk labels", async () => {
    const ens = fakeEns();
    ens.write(recordCalls("fx.autark.eth", agentRecords({ ...fx, endpoint: "https://x.example" })));
    ens.write([
      ...recordCalls("autark.eth", { texts: { "agent-fleet": JSON.stringify(["fx", "../evil", 7]) }, addresses: [], data: {} }),
    ]);
    const fleet = await listFleet(ens.client, "autark.eth");
    expect(fleet.map((a) => a.name)).toEqual(["fx.autark.eth"]);
  });

  it("parseContext refuses anything that is not a complete version-1 description", () => {
    expect(parseContext("not json")).toBeNull();
    expect(parseContext(JSON.stringify({ ...fx }))).toBeNull(); // no version
    expect(parseContext(JSON.stringify({ version: 1, ...fx, payTo: "0xabc" }))).toBeNull();
    expect(parseContext(JSON.stringify({ version: 1, ...fx }))).toEqual(fx);
  });
});
