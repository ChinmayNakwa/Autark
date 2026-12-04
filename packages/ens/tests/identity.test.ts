import { type Hex, decodeFunctionData, domainSeparator, encodeFunctionResult, keccak256, toBytes } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { namehash } from "viem/ens";
import { describe, expect, it } from "vitest";
import {
  type AgentContext,
  CONSENT_TYPES,
  ERC8004_IDENTITY_REGISTRY,
  MAX_CONSENT_SECONDS,
  accountProofKey,
  agentRecords,
  agentRegistryId,
  consentDomain,
  decodeAccounts,
  encodeAccounts,
  encodeProof,
  identityRegistryAbi,
  parseContext,
  permissionedResolverAbi,
  recordCalls,
  registrationFile,
  registrationKey,
  registrationUri,
  resolveAgent,
  signConsent,
  verifyConsent,
} from "../src/index.js";

const NOW = 1_800_000_000;
const YEAR = 365 * 24 * 3600;
const payee = privateKeyToAccount(`0x${"a1".repeat(32)}`);
const wallet = privateKeyToAccount(`0x${"b2".repeat(32)}`);
const stranger = privateKeyToAccount(`0x${"c3".repeat(32)}`);
const EVM = { "0.0.11710369": payee.address } as Record<string, Hex>;
const payeeEvm = async (id: string) => EVM[id] ?? null;

const fx: AgentContext = {
  id: "fx-rates",
  name: "FX Pulse",
  category: "data",
  method: "GET",
  price: "1000",
  network: "hedera:testnet",
  asset: "0.0.0",
  payTo: "0.0.11710369",
  inputSchema: { type: "object" },
  outputSchema: { type: "object" },
};

/** Universal Resolver answering from records written by recordCalls (same shape as the resolver tests' fake). */
function fakeEns() {
  const store = new Map<string, string>();
  const nameOf = (dns: Hex) => {
    const b = Buffer.from(dns.slice(2), "hex");
    const labels: string[] = [];
    for (let i = 0; b[i]; i += b[i] + 1) labels.push(b.subarray(i + 1, i + 1 + b[i]).toString());
    return labels.join(".");
  };
  const write = (calls: Hex[]) => {
    for (const c of calls) {
      const { functionName, args } = decodeFunctionData({ abi: permissionedResolverAbi, data: c });
      store.set(`${functionName.replace(/^set/, "").toLowerCase()}|${namehash(nameOf(args![0] as Hex))}|${args![1]}`, args![2] as string);
    }
  };
  const client = {
    readContract: async ({ args }: any) => {
      const call = decodeFunctionData({ abi: permissionedResolverAbi, data: args[1] });
      const [node, key] = call.args as [Hex, string | bigint];
      const kind = call.functionName === "addr" ? "address" : call.functionName;
      const v = store.get(`${kind}|${node}|${key}`) ?? (call.functionName === "text" ? "" : "0x");
      return [encodeFunctionResult({ abi: permissionedResolverAbi, functionName: call.functionName as "text", result: v }), "0x"];
    },
  };
  return { write, set: (kind: string, name: string, key: string, v: string) => store.set(`${kind}|${namehash(name)}|${key}`, v), client: client as any };
}

/** An ERC-8004 registry with one agent. */
function fakeRegistry(agentId: bigint, file: object, owner: Hex) {
  return {
    getCode: async () => "0x" as Hex,
    readContract: async ({ functionName, args }: any) => {
      if (args[0] !== agentId) throw new Error("execution reverted: ERC721NonexistentToken");
      if (functionName === "tokenURI") return registrationUri(file as any);
      return owner;
    },
  } as any;
}

describe("ENSIP-28 encodings match the spec", () => {
  it("Consent type hash and the domain separators for mainnet and Sepolia", () => {
    const typeString = `Consent(${CONSENT_TYPES.Consent.map((f) => `${f.type} ${f.name}`).join(",")})`;
    expect(keccak256(toBytes(typeString))).toBe("0x8dff32c14409d396587044aa7663b77f60b1d374ec13710f3f0acdc3a810a94d");
    expect(domainSeparator({ domain: consentDomain(1) })).toBe("0xefbd5fd6831eeaf1b039217878898cb25c5afb12a1789321e1e4b870d56bdab0");
    expect(domainSeparator({ domain: consentDomain(11155111) })).toBe("0x0e8de794261382cbb6e04b05bebc36d7e32e3461ee7f992d81fb7236a1419cd6");
  });

  it("accounts round-trip as 32-byte words; proof keys use the lowercase address", () => {
    const v = encodeAccounts([payee.address, wallet.address]);
    expect((v.length - 2) / 2).toBe(64);
    expect(decodeAccounts(v)).toEqual([payee.address, wallet.address]);
    expect(() => decodeAccounts("0x1234")).toThrow(/multiple of 32/);
    expect(accountProofKey(296, payee.address)).toBe(`accounts[296][${payee.address.toLowerCase()}]`);
  });
});

describe("ENSIP-28 consent", () => {
  const sign = (who = payee, name = "fx.autark.eth", expiresAt = BigInt(NOW + YEAR)) => signConsent(who, { name, accountChainId: 296, expiresAt });

  it("verifies the account's own signature, and nothing copied or stretched", async () => {
    const proof = await sign();
    expect(await verifyConsent("fx.autark.eth", 296, payee.address, proof, { now: NOW })).toMatchObject({ verified: true, expiresAt: NOW + YEAR });
    // copied to another name, another chain, another account
    expect((await verifyConsent("city.autark.eth", 296, payee.address, proof, { now: NOW })).reason).toMatch(/another account/);
    expect((await verifyConsent("fx.autark.eth", 295, payee.address, proof, { now: NOW })).verified).toBe(false);
    expect((await verifyConsent("fx.autark.eth", 296, wallet.address, proof, { now: NOW })).verified).toBe(false);
    // signed against another ENS deployment (mainnet domain)
    expect((await verifyConsent("fx.autark.eth", 296, payee.address, proof, { now: NOW, nameChainId: 1 })).verified).toBe(false);
  });

  it("refuses expired, over-long, unexpiring and empty proofs", async () => {
    expect((await verifyConsent("fx.autark.eth", 296, payee.address, await sign(payee, "fx.autark.eth", BigInt(NOW)), { now: NOW })).reason).toBe("consent expired");
    const long = await sign(payee, "fx.autark.eth", BigInt(NOW + MAX_CONSENT_SECONDS + 1));
    expect((await verifyConsent("fx.autark.eth", 296, payee.address, long, { now: NOW })).reason).toMatch(/two years/);
    expect((await verifyConsent("fx.autark.eth", 296, payee.address, encodeProof(0n, "0x12"), { now: NOW })).reason).toMatch(/no expiry/);
    expect((await verifyConsent("fx.autark.eth", 296, payee.address, encodeProof(BigInt(NOW + 10), "0x"), { now: NOW })).reason).toMatch(/no signature/);
    expect((await verifyConsent("fx.autark.eth", 296, payee.address, null, { now: NOW })).reason).toMatch(/no consent record/);
  });

  it("a contract account is checked by ERC-1271 when a chain client is given", async () => {
    const proof = await sign(stranger);
    const chain = (magic: Hex | Error) =>
      ({ getCode: async () => "0x6080", readContract: async () => (magic instanceof Error ? Promise.reject(magic) : magic) }) as any;
    expect((await verifyConsent("fx.autark.eth", 296, wallet.address, proof, { now: NOW, accountClient: chain("0x1626ba7e") })).verified).toBe(true);
    expect((await verifyConsent("fx.autark.eth", 296, wallet.address, proof, { now: NOW, accountClient: chain("0xffffffff") })).verified).toBe(false);
    expect((await verifyConsent("fx.autark.eth", 296, wallet.address, proof, { now: NOW, accountClient: chain(new Error("revert")) })).reason).toMatch(/reverted/);
  });
});

describe("a name's identity, resolved", () => {
  const owned = async (...who: (typeof payee)[]) => ({
    chainId: 296,
    proofs: await Promise.all(who.map(async (w) => ({ account: w.address, proof: await signConsent(w, { name: "fx.autark.eth", accountChainId: 296, expiresAt: BigInt(NOW + YEAR) }) }))),
  });

  it("lists every owned account; the payee's consent is what makes the name hireable when required", async () => {
    const ens = fakeEns();
    ens.write(recordCalls("fx.autark.eth", agentRecords({ ...fx, endpoint: "https://x.example", owned: await owned(payee, wallet) })));
    const a = await resolveAgent(ens.client, "fx.autark.eth", { identity: { payeeEvm, requirePayeeConsent: true, now: NOW } });
    expect(a.ownedAccounts.map((o) => [o.address, o.verified])).toEqual([
      [payee.address, true],
      [wallet.address, true],
    ]);
    expect(a.payeeConsented).toBe(true);
    expect(a.problems).toEqual([]);
  });

  it("a payee that never signed is refused; without the requirement it is only reported", async () => {
    const ens = fakeEns();
    ens.write(recordCalls("fx.autark.eth", agentRecords({ ...fx, endpoint: "https://x.example", owned: await owned(wallet) })));
    const strict = await resolveAgent(ens.client, "fx.autark.eth", { identity: { payeeEvm, requirePayeeConsent: true, now: NOW } });
    expect(strict.payeeConsented).toBe(false);
    expect(strict.problems[0]).toMatch(/payee 0.0.11710369 has not consented to fx.autark.eth/);
    const lax = await resolveAgent(ens.client, "fx.autark.eth", { identity: { payeeEvm, now: NOW } });
    expect(lax.problems).toEqual([]);
    expect(lax.payeeConsented).toBe(false);
  });

  it("a payee lookup that fails throws (an outage is not a verdict)", async () => {
    const ens = fakeEns();
    ens.write(recordCalls("fx.autark.eth", agentRecords({ ...fx, endpoint: "https://x.example", owned: await owned(payee) })));
    const down = async () => Promise.reject(new Error("mirror down"));
    await expect(resolveAgent(ens.client, "fx.autark.eth", { identity: { payeeEvm: down, requirePayeeConsent: true, now: NOW } })).rejects.toThrow(/mirror down/);
  });
});

describe("ENSIP-25 with an ERC-8004 registry", () => {
  it("the record key matches the ENSIP-25 example", () => {
    expect(registrationKey(1, "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432", "167")).toBe(
      "agent-registration[0x000100000101148004a169fb4a3325136eb29fa0ceb6d2e539a432][167]",
    );
    expect(registrationKey(296, ERC8004_IDENTITY_REGISTRY, "7")).toBe(`agent-registration[0x0001000002012814${ERC8004_IDENTITY_REGISTRY.slice(2).toLowerCase()}][7]`);
    expect(() => registrationKey(296, ERC8004_IDENTITY_REGISTRY, "7]")).toThrow();
  });

  const reg = { agentRegistry: agentRegistryId(296), agentId: "42" };
  const file = (ensName: string) => registrationFile({ ensName, description: "fx", endpoint: "https://x.example", chainId: 296, agentId: 42 });

  it("verified when the name carries the record and the registry entry names the name back", async () => {
    const ens = fakeEns();
    ens.write(recordCalls("fx.autark.eth", agentRecords({ ...fx, registrations: [reg], endpoint: "https://x.example" })));
    const a = await resolveAgent(ens.client, "fx.autark.eth", { identity: { chainClient: fakeRegistry(42n, file("fx.autark.eth"), payee.address) } });
    expect(a.context?.registrations).toEqual([reg]);
    expect(a.registrations).toEqual([{ ...reg, ensRecord: true, registryNamesThis: true, owner: payee.address, agentWallet: payee.address, verified: true }]);
  });

  it("not verified when the registry entry names another name, or the token does not exist, or the record is missing", async () => {
    const ens = fakeEns();
    ens.write(recordCalls("fx.autark.eth", agentRecords({ ...fx, registrations: [reg], endpoint: "https://x.example" })));
    const other = await resolveAgent(ens.client, "fx.autark.eth", { identity: { chainClient: fakeRegistry(42n, file("evil.eth"), payee.address) } });
    expect(other.registrations[0]).toMatchObject({ ensRecord: true, registryNamesThis: false, verified: false });
    const gone = await resolveAgent(ens.client, "fx.autark.eth", { identity: { chainClient: fakeRegistry(7n, file("fx.autark.eth"), payee.address) } });
    expect(gone.registrations[0]).toMatchObject({ registryNamesThis: false, verified: false });
    ens.set("text", "fx.autark.eth", registrationKey(296, ERC8004_IDENTITY_REGISTRY, "42"), "");
    const unclaimed = await resolveAgent(ens.client, "fx.autark.eth", { identity: { chainClient: fakeRegistry(42n, file("fx.autark.eth"), payee.address) } });
    expect(unclaimed.registrations[0]).toMatchObject({ ensRecord: false, verified: false });
  });

  it("agent-context keeps well-formed registrations only", () => {
    const ctx = (r: unknown) => parseContext(JSON.stringify({ version: 1, ...fx, registrations: r }));
    expect(ctx([reg])?.registrations).toEqual([reg]);
    expect(ctx([{ agentRegistry: "nope", agentId: "1" }])?.registrations).toBeUndefined();
    void identityRegistryAbi;
  });
});
