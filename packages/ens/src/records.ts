import { type Hex, bytesToHex, encodeAbiParameters, getAddress, hexToBytes, isAddress } from "viem";
import { ACCOUNTS_CHAINS_KEY, accountProofKey, accountsKey, encodeAccounts, registrationKey } from "./identity.js";

/**
 * How an Autark agent is written into ENS. Each agent is a subname of the fleet's name (fx.autark.eth) carrying:
 *   agent-context          ENSIP-26 text: JSON describing what it sells (price, asset, schemas, payee)
 *   agent-endpoint[web]    ENSIP-26 text: the x402 endpoint to call
 *   agent-endpoint[mcp]    ENSIP-26 text: the MCP endpoint, if it has one
 *   agent-status           text: active | paused | insolvent | replaced-by:<name>
 *   addr(coinType 296)     ENSIP-11: the payee's Hedera account as its long-zero EVM address (the payment address)
 *   payment-preference     ENSIP-31 data: ERC-7930 entries naming the asset and chain it wants to be paid in
 *   accounts[296], accounts[296][0x..], accounts-chains
 *                          ENSIP-28 data: the Hedera accounts the agent owns, each with its own signed consent
 *   agent-registration[<registry>][<id>]
 *                          ENSIP-25 text: "1", the agent's ERC-8004 entry (also listed in agent-context.registrations)
 * The fleet's own name lists its members in `agent-fleet` (JSON array of labels), since names cannot be enumerated.
 */

export const TEXT = {
  context: "agent-context",
  endpointWeb: "agent-endpoint[web]",
  endpointMcp: "agent-endpoint[mcp]",
  status: "agent-status",
  fleet: "agent-fleet",
  description: "description",
  url: "url",
} as const;
export const DATA = { paymentPreference: "payment-preference" } as const;

/** Hedera's EVM chain ids: the chain the payment address lives on. */
export const HEDERA_CHAIN_ID = { "hedera:testnet": 296, "hedera:mainnet": 295, "hedera:previewnet": 297 } as const;

/** ENSIP-11: coin type of an EVM chain = 0x80000000 | chainId (296 -> 2147483944). */
export const coinTypeForChain = (chainId: number): bigint => BigInt((0x80000000 | chainId) >>> 0);

export function hederaChainId(network: string): number {
  const id = HEDERA_CHAIN_ID[network as keyof typeof HEDERA_CHAIN_ID];
  if (!id) throw new Error(`not a Hedera network: ${network}`);
  return id;
}

/** 0.0.x -> its long-zero EVM address (0x000...0<num>), the form Hedera's EVM uses for any account. */
export function hederaToEvm(accountId: string): Hex {
  const m = /^0\.0\.(\d+)$/.exec(accountId);
  if (!m) throw new Error(`not a Hedera account id: ${accountId}`);
  const num = BigInt(m[1]);
  if (num >= 1n << 64n) throw new Error(`account number too large: ${accountId}`);
  return getAddress(`0x${num.toString(16).padStart(40, "0")}`);
}

/** A long-zero EVM address back to 0.0.x; null for any other address (an alias cannot be mapped without a lookup). */
export function evmToHedera(address: string): string | null {
  if (!isAddress(address, { strict: false })) return null;
  const hex = address.slice(2).toLowerCase();
  if (!/^0{24}/.test(hex)) return null; // shard 0, realm 0, num in the last 8 bytes
  const num = BigInt(`0x${hex.slice(24)}`);
  return num > 0n ? `0.0.${num}` : null;
}

/** CAIP-350 EVM chain reference: the chain id as minimal big-endian bytes (1 -> 01, 296 -> 0128, 8453 -> 2105). */
function chainReference(chainId: number): Uint8Array {
  if (!Number.isSafeInteger(chainId) || chainId <= 0) throw new Error(`bad chain id ${chainId}`);
  let hex = chainId.toString(16);
  if (hex.length % 2) hex = `0${hex}`;
  return hexToBytes(`0x${hex}`);
}

/** ERC-7930 v1 interoperable address on an EVM chain; no address = the chain itself (its native asset in ENSIP-31). */
export function erc7930(chainId: number, address?: string): Hex {
  const ref = chainReference(chainId);
  const addr = address ? hexToBytes(getAddress(address)) : new Uint8Array();
  return bytesToHex(new Uint8Array([0x00, 0x01, 0x00, 0x00, ref.length, ...ref, addr.length, ...addr]));
}

export interface InteropAddress {
  chainType: number;
  chainId: number | null;
  address: Hex | null;
}

/** Splits concatenated ERC-7930 entries (an ENSIP-31 record). Throws on any malformed entry: the record is then ignored. */
export function decodeErc7930List(value: Hex): InteropAddress[] {
  const b = hexToBytes(value);
  const out: InteropAddress[] = [];
  let i = 0;
  while (i < b.length) {
    if (i + 5 > b.length) throw new Error("truncated ERC-7930 entry");
    const version = (b[i] << 8) | b[i + 1];
    if (version !== 1) throw new Error(`unsupported ERC-7930 version ${version}`);
    const chainType = (b[i + 2] << 8) | b[i + 3];
    const refLen = b[i + 4];
    const ref = b.slice(i + 5, i + 5 + refLen);
    const addrLenAt = i + 5 + refLen;
    if (addrLenAt >= b.length) throw new Error("truncated ERC-7930 entry");
    const addrLen = b[addrLenAt];
    const addr = b.slice(addrLenAt + 1, addrLenAt + 1 + addrLen);
    if (ref.length !== refLen || addr.length !== addrLen) throw new Error("truncated ERC-7930 entry");
    if (refLen === 0 && addrLen === 0) throw new Error("ERC-7930 entry with neither chain nor address");
    out.push({
      chainType,
      chainId: refLen ? Number(BigInt(bytesToHex(ref))) : null,
      address: addrLen ? bytesToHex(addr) : null,
    });
    i = addrLenAt + 1 + addrLen;
  }
  return out;
}

/** ENSIP-31 value for one asset on a Hedera network: HBAR (0.0.0) is the chain's native asset, a token its EVM address. */
export function paymentPreference(network: string, asset: string): Hex {
  const chainId = hederaChainId(network);
  return asset === "0.0.0" ? erc7930(chainId) : erc7930(chainId, hederaToEvm(asset));
}

/** The agent's description in its `agent-context` record (ENSIP-26 allows any format; this one is JSON). */
export interface AgentContext {
  /** The marketplace id of the service this name stands for. */
  id: string;
  name: string;
  description?: string;
  category: string;
  method: "GET" | "POST";
  /** Price per call in the asset's base units (tinybars for HBAR). */
  price: string;
  network: string;
  asset: string;
  /** Hedera account the agent is paid into (must equal the ENSIP-11 address record). */
  payTo: string;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
  /** ERC-8004 entries this agent is registered as (agentRegistry eip155:<chain>:<registry>); checked by ENSIP-25. */
  registrations?: { agentRegistry: string; agentId: string }[];
}

export function encodeContext(c: AgentContext): string {
  return JSON.stringify({ version: 1, ...c });
}

export function parseContext(value: string): AgentContext | null {
  try {
    const v = JSON.parse(value) as Partial<AgentContext> & { version?: number };
    if (v.version !== 1) return null;
    if (!v.id || !v.name || !v.category || !v.price || !v.network || !v.asset || !v.payTo || !v.inputSchema || !v.outputSchema) return null;
    if (v.method !== "GET" && v.method !== "POST") return null;
    if (!/^\d+$/.test(v.price) || !/^0\.0\.\d+$/.test(v.payTo)) return null;
    const registrations = Array.isArray(v.registrations)
      ? v.registrations.filter(
          (r): r is { agentRegistry: string; agentId: string } =>
            !!r && /^eip155:\d+:0x[0-9a-fA-F]{40}$/.test(String(r.agentRegistry)) && /^\d+$/.test(String(r.agentId)),
        )
      : [];
    return {
      id: v.id,
      name: v.name,
      description: v.description,
      category: v.category,
      method: v.method,
      price: v.price,
      network: v.network,
      asset: v.asset,
      payTo: v.payTo,
      inputSchema: v.inputSchema,
      outputSchema: v.outputSchema,
      ...(registrations.length ? { registrations: registrations.map((r) => ({ agentRegistry: r.agentRegistry, agentId: String(r.agentId) })) } : {}),
    };
  } catch {
    return null;
  }
}

export type AgentStatus = "active" | "paused" | "insolvent" | `replaced-by:${string}`;

/** Everything one agent name carries, ready to be written by the resolver's setText / setAddress / setData. */
export interface AgentRecords {
  texts: Record<string, string>;
  addresses: { coinType: bigint; address: Hex }[];
  data: Record<string, Hex>;
}

/** The ENSIP-28 records for one chain: each account with its encoded consent (from signConsent). */
export interface OwnedAccountRecords {
  chainId: number;
  proofs: { account: Hex; proof: Hex }[];
}

export function agentRecords(
  c: AgentContext & { endpoint: string; mcpEndpoint?: string; status?: AgentStatus; owned?: OwnedAccountRecords },
): AgentRecords {
  const { endpoint, mcpEndpoint, status, owned, ...context } = c;
  const texts: Record<string, string> = {
    [TEXT.context]: encodeContext(context),
    [TEXT.endpointWeb]: endpoint,
    [TEXT.status]: status ?? "active",
    [TEXT.description]: context.description ?? context.name,
  };
  if (mcpEndpoint) texts[TEXT.endpointMcp] = mcpEndpoint;
  for (const r of context.registrations ?? []) {
    const [, chain, registry] = r.agentRegistry.split(":");
    texts[registrationKey(Number(chain), registry, r.agentId)] = "1";
  }
  const data: Record<string, Hex> = { [DATA.paymentPreference]: paymentPreference(context.network, context.asset) };
  if (owned?.proofs.length) {
    data[accountsKey(owned.chainId)] = encodeAccounts(owned.proofs.map((p) => p.account));
    data[ACCOUNTS_CHAINS_KEY] = encodeAbiParameters([{ type: "uint256" }], [BigInt(owned.chainId)]);
    for (const p of owned.proofs) data[accountProofKey(owned.chainId, p.account)] = p.proof;
  }
  return {
    texts,
    addresses: [{ coinType: coinTypeForChain(hederaChainId(context.network)), address: hederaToEvm(context.payTo) }],
    data,
  };
}
