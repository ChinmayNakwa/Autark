import {
  type Hex,
  type LocalAccount,
  type PublicClient,
  decodeAbiParameters,
  encodeAbiParameters,
  getAddress,
  hashTypedData,
  isAddressEqual,
  parseAbi,
  recoverAddress,
  size,
  sliceHex,
  zeroAddress,
} from "viem";
import { namehash, normalize } from "viem/ens";
import { SEPOLIA_ENS } from "./deployments.js";
import { erc7930 } from "./records.js";

/**
 * Who an agent name is, beyond who it pays:
 *   ENSIP-28  accounts[<chainId>]             the accounts the name lists on a chain (abi-encoded addresses)
 *             accounts[<chainId>][<account>]  each account's consent: abi.encode(uint256 expiresAt, bytes signature),
 *                                             an EIP-712 signature by that account over (node, chain, account, expiresAt)
 *   ENSIP-25  agent-registration[<registry>][<agentId>]  "1": the name owner attests the name is that ERC-8004 agent
 * An owned account is not a payment address (the ENSIP-11 record stays that); a consent proves the account agreed.
 */

// ---------------------------------------------------------------------------------------------------------------
// ENSIP-28: ENS name owned accounts
// ---------------------------------------------------------------------------------------------------------------

export const accountsKey = (chainId: number) => `accounts[${chainId}]`;
export const accountProofKey = (chainId: number, account: string) => `accounts[${chainId}][${getAddress(account).toLowerCase()}]`;
export const ACCOUNTS_CHAINS_KEY = "accounts-chains";

/** A proof may be valid for at most two years before it expires. */
export const MAX_CONSENT_SECONDS = 2 * 365 * 24 * 60 * 60;

export const CONSENT_TYPES = {
  Consent: [
    { name: "node", type: "bytes32" },
    { name: "accountChainId", type: "uint256" },
    { name: "account", type: "address" },
    { name: "expiresAt", type: "uint256" },
  ],
} as const;

/** The domain binds a proof to the ENS deployment the name's records are on (no verifyingContract, by design). */
export const consentDomain = (nameChainId: number) => ({ name: "ENS Name Owned Accounts", version: "1", chainId: nameChainId }) as const;

export interface ConsentFields {
  name: string;
  accountChainId: number;
  account: Hex;
  expiresAt: bigint;
  /** The chain the name's records are on: Sepolia for this fleet. */
  nameChainId?: number;
}

export function consentTypedData(c: ConsentFields) {
  return {
    domain: consentDomain(c.nameChainId ?? SEPOLIA_ENS.chainId),
    types: CONSENT_TYPES,
    primaryType: "Consent" as const,
    message: { node: namehash(normalize(c.name)), accountChainId: BigInt(c.accountChainId), account: getAddress(c.account), expiresAt: c.expiresAt },
  };
}

/** The account itself signs that it consents to being listed under the name. */
export async function signConsent(signer: LocalAccount, c: Omit<ConsentFields, "account">): Promise<Hex> {
  const signature = await signer.signTypedData(consentTypedData({ ...c, account: signer.address }));
  return encodeProof(c.expiresAt, signature);
}

export const encodeAccounts = (accounts: string[]): Hex =>
  encodeAbiParameters(
    accounts.map(() => ({ type: "address" })),
    accounts.map((a) => getAddress(a)),
  );

/** Consecutive 32-byte words, each an address in its low 20 bytes. Throws when the length is not a multiple of 32. */
export function decodeAccounts(value: Hex): Hex[] {
  const n = size(value);
  if (n % 32) throw new Error(`accounts record is ${n} bytes, not a multiple of 32`);
  const out: Hex[] = [];
  for (let i = 0; i < n; i += 32) out.push(getAddress(sliceHex(value, i + 12, i + 32)));
  return out;
}

export const encodeProof = (expiresAt: bigint, signature: Hex): Hex =>
  encodeAbiParameters([{ type: "uint256" }, { type: "bytes" }], [expiresAt, signature]);

export function decodeProof(value: Hex): { expiresAt: bigint; signature: Hex } {
  const [expiresAt, signature] = decodeAbiParameters([{ type: "uint256" }, { type: "bytes" }], value);
  return { expiresAt, signature };
}

const erc1271Abi = parseAbi(["function isValidSignature(bytes32 hash, bytes signature) view returns (bytes4)"]);
const ERC1271_MAGIC = "0x1626ba7e";

export interface OwnedAccount {
  address: Hex;
  expiresAt: number | null;
  verified: boolean;
  /** Why it is not verified. */
  reason?: string;
}

export interface VerifyConsentOptions {
  nameChainId?: number;
  /** Unix seconds; defaults to now. */
  now?: number;
  /**
   * A client on the account's chain. With it, an account that has code is checked by ERC-1271 first, as ENSIP-28
   * requires; without it every account is checked by ecrecover (right for Hedera's ECDSA accounts, which have no code).
   */
  accountClient?: Pick<PublicClient, "getCode" | "readContract">;
}

/** Checks one listed account's proof. Never throws for a bad proof; a failed chain read does throw. */
export async function verifyConsent(name: string, chainId: number, account: Hex, proof: Hex | null, opts: VerifyConsentOptions = {}): Promise<OwnedAccount> {
  const bad = (reason: string, expiresAt: number | null = null): OwnedAccount => ({ address: account, expiresAt, verified: false, reason });
  if (!proof) return bad("no consent record");
  let decoded: { expiresAt: bigint; signature: Hex };
  try {
    decoded = decodeProof(proof);
  } catch {
    return bad("consent record is not abi.encode(uint256, bytes)");
  }
  const { expiresAt, signature } = decoded;
  const exp = Number(expiresAt);
  const now = opts.now ?? Math.floor(Date.now() / 1000);
  if (expiresAt === 0n) return bad("consent has no expiry");
  if (size(signature) === 0) return bad("consent has no signature", exp);
  if (BigInt(now) >= expiresAt) return bad("consent expired", exp);
  if (expiresAt - BigInt(now) > BigInt(MAX_CONSENT_SECONDS)) return bad("consent runs more than two years", exp);

  const digest = hashTypedData(consentTypedData({ name, accountChainId: chainId, account, expiresAt, nameChainId: opts.nameChainId }));
  const code = opts.accountClient ? await opts.accountClient.getCode({ address: account }) : undefined;
  if (code && code !== "0x") {
    try {
      const magic = await opts.accountClient!.readContract({ address: account, abi: erc1271Abi, functionName: "isValidSignature", args: [digest, signature] });
      return magic === ERC1271_MAGIC ? { address: account, expiresAt: exp, verified: true } : bad("ERC-1271 check refused the consent", exp);
    } catch {
      return bad("ERC-1271 check reverted", exp);
    }
  }
  try {
    const signer = await recoverAddress({ hash: digest, signature });
    if (!isAddressEqual(signer, zeroAddress) && isAddressEqual(signer, account)) return { address: account, expiresAt: exp, verified: true };
    return bad("consent was signed by another account", exp);
  } catch {
    return bad("consent signature is malformed", exp);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// ENSIP-25: AI agent registry verification, against an ERC-8004 identity registry
// ---------------------------------------------------------------------------------------------------------------

/** The ERC-8004 identity registry; the same address (and bytecode) on Sepolia and on Hedera testnet. */
export const ERC8004_IDENTITY_REGISTRY = "0x8004A818BFB912233c491871b3d84c89A494BD9e" as const;

export const identityRegistryAbi = parseAbi([
  "function register(string agentURI) returns (uint256 agentId)",
  "function setAgentURI(uint256 agentId, string newURI)",
  "function tokenURI(uint256 agentId) view returns (string)",
  "function ownerOf(uint256 agentId) view returns (address)",
  "function getAgentWallet(uint256 agentId) view returns (address)",
  "event Registered(uint256 indexed agentId, string agentURI, address indexed owner)",
]);

/** ERC-8004's agentRegistry string: eip155:<chainId>:<registry>. */
export const agentRegistryId = (chainId: number, registry: string = ERC8004_IDENTITY_REGISTRY) => `eip155:${chainId}:${getAddress(registry)}`;

export function parseAgentRegistryId(id: string): { chainId: number; registry: Hex } | null {
  const m = /^eip155:(\d+):(0x[0-9a-fA-F]{40})$/.exec(id);
  return m ? { chainId: Number(m[1]), registry: getAddress(m[2]) } : null;
}

/** agent-registration[<ERC-7930 registry, lowercase hex>][<agentId>] */
export function registrationKey(chainId: number, registry: string, agentId: string): string {
  if (/[[\]]/.test(agentId) || !agentId) throw new Error(`bad agent id ${agentId}`);
  return `agent-registration[${erc7930(chainId, registry).toLowerCase()}][${agentId}]`;
}

export interface RegistrationFile {
  type: "https://eips.ethereum.org/EIPS/eip-8004#registration-v1";
  name: string;
  description: string;
  image: string;
  services: { name: string; endpoint: string; version?: string }[];
  x402Support: boolean;
  active: boolean;
  registrations: { agentId: number; agentRegistry: string }[];
  supportedTrust?: string[];
}

/** The ERC-8004 registration file for a fleet agent: it names its ENS name as a service, which ENSIP-25 checks. */
export function registrationFile(a: {
  ensName: string;
  description: string;
  endpoint: string;
  mcpEndpoint?: string | null;
  chainId: number;
  agentId?: number;
}): RegistrationFile {
  const services: RegistrationFile["services"] = [
    { name: "ENS", endpoint: a.ensName, version: "v1" },
    { name: "web", endpoint: a.endpoint },
  ];
  if (a.mcpEndpoint) services.push({ name: "MCP", endpoint: a.mcpEndpoint });
  return {
    type: "https://eips.ethereum.org/EIPS/eip-8004#registration-v1",
    name: a.ensName,
    description: a.description,
    image: "",
    services,
    x402Support: true,
    active: true,
    registrations: a.agentId === undefined ? [] : [{ agentId: a.agentId, agentRegistry: agentRegistryId(a.chainId) }],
    supportedTrust: ["reputation"],
  };
}

/** The file stored on chain: a base64 data: URI, so the registry needs nothing hosted. */
export const registrationUri = (f: RegistrationFile) => `data:application/json;base64,${Buffer.from(JSON.stringify(f)).toString("base64")}`;

/** Reads a registration file from its agentURI: data: URIs inline, http(s) by fetch. Null when it cannot be read. */
export async function readRegistrationFile(uri: string, fetchFn: typeof fetch = fetch): Promise<RegistrationFile | null> {
  try {
    const m = /^data:application\/json(;base64)?,(.*)$/s.exec(uri);
    if (m) return JSON.parse(m[1] ? Buffer.from(m[2], "base64").toString("utf8") : decodeURIComponent(m[2])) as RegistrationFile;
    if (/^https?:\/\//.test(uri)) {
      const res = await fetchFn(uri);
      return res.ok ? ((await res.json()) as RegistrationFile) : null;
    }
    return null;
  } catch {
    return null;
  }
}

export interface RegistrationCheck {
  agentRegistry: string;
  agentId: string;
  /** ENS side: the name carries a non-empty agent-registration record for this entry. */
  ensRecord: boolean;
  /** Registry side: the agent's registration file names this ENS name. Null when the registry was not read. */
  registryNamesThis: boolean | null;
  owner: Hex | null;
  agentWallet: Hex | null;
  /** Both directions hold. */
  verified: boolean;
}

type RegistryReader = Pick<PublicClient, "readContract">;

/**
 * ENSIP-25 both ways: the name's record (registry-to-ENS, as the ENSIP defines it) and the registry entry naming the
 * name back. Without a registry client only the ENS side is checked. A registry that cannot be read throws.
 */
export async function checkRegistration(
  name: string,
  reg: { agentRegistry: string; agentId: string },
  ensRecord: string | null,
  registryClient?: RegistryReader,
  fetchFn?: typeof fetch,
): Promise<RegistrationCheck> {
  const base = { agentRegistry: reg.agentRegistry, agentId: reg.agentId, ensRecord: !!ensRecord, registryNamesThis: null, owner: null, agentWallet: null };
  const parsed = parseAgentRegistryId(reg.agentRegistry);
  if (!registryClient || !parsed) return { ...base, verified: false };
  const id = BigInt(reg.agentId);
  let uri: string, owner: Hex, wallet: Hex;
  try {
    [uri, owner, wallet] = await Promise.all([
      registryClient.readContract({ address: parsed.registry, abi: identityRegistryAbi, functionName: "tokenURI", args: [id] }),
      registryClient.readContract({ address: parsed.registry, abi: identityRegistryAbi, functionName: "ownerOf", args: [id] }),
      registryClient.readContract({ address: parsed.registry, abi: identityRegistryAbi, functionName: "getAgentWallet", args: [id] }),
    ]);
  } catch (err) {
    // A token that does not exist reverts too; that is an answer, not an outage.
    if (/nonexistent|ERC721NonexistentToken|reverted/i.test(String((err as Error)?.message))) return { ...base, registryNamesThis: false, verified: false };
    throw err;
  }
  const file = await readRegistrationFile(uri, fetchFn);
  const target = normalize(name);
  const namesThis = !!file?.services?.some((s) => s?.name === "ENS" && typeof s.endpoint === "string" && s.endpoint.toLowerCase() === target);
  return { ...base, registryNamesThis: namesThis, owner, agentWallet: wallet, verified: !!ensRecord && namesThis };
}
