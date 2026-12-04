import { type Abi, type Hex, type PublicClient, bytesToHex, decodeFunctionResult, encodeFunctionData, stringToBytes } from "viem";
import { namehash, normalize } from "viem/ens";
import { permissionedResolverAbi, universalResolverAbi } from "./abi.js";
import { SEPOLIA_ENS } from "./deployments.js";
import {
  type OwnedAccount,
  type RegistrationCheck,
  type VerifyConsentOptions,
  accountProofKey,
  accountsKey,
  checkRegistration,
  decodeAccounts,
  parseAgentRegistryId,
  registrationKey,
  verifyConsent,
} from "./identity.js";
import {
  type AgentContext,
  type AgentStatus,
  DATA,
  HEDERA_CHAIN_ID,
  type InteropAddress,
  TEXT,
  coinTypeForChain,
  decodeErc7930List,
  evmToHedera,
  hederaChainId,
  hederaToEvm,
  parseContext,
} from "./records.js";

/** DNS wire format of a name (each label length-prefixed, then a zero byte): what ENSv2 resolvers take. */
export function dnsEncode(name: string): Hex {
  const out: number[] = [];
  for (const label of name.split(".")) {
    const bytes = stringToBytes(label);
    if (bytes.length === 0 || bytes.length > 255) throw new Error(`bad label in ${name}`);
    out.push(bytes.length, ...bytes);
  }
  out.push(0);
  return bytesToHex(new Uint8Array(out));
}

export interface ResolveOptions {
  universalResolver?: Hex;
  /** ENSIP-28 / ENSIP-25 checks. Without it, owned accounts are still read and checked by ecrecover. */
  identity?: IdentityOptions;
}

export interface IdentityOptions {
  /** The payee's EVM address on its chain (a Hedera account's alias, from the mirror node); null if it has none. */
  payeeEvm?: (accountId: string) => Promise<Hex | null>;
  /** A client on the agents' chain (Hedera): ERC-1271 for accounts with code, and the ERC-8004 registry. */
  chainClient?: VerifyConsentOptions["accountClient"] & Pick<PublicClient, "readContract">;
  /** Refuse a name whose payee has not signed consent to it (needs payeeEvm). */
  requirePayeeConsent?: boolean;
  now?: number;
  fetch?: typeof fetch;
}

type ReadClient = Pick<PublicClient, "readContract">;

/** One record read through the Universal Resolver; null when the name has no resolver or the call fails. */
async function read(client: ReadClient, name: string, fn: "text" | "addr" | "data", arg: string | bigint, opts: ResolveOptions): Promise<Hex | string | null> {
  const node = namehash(name);
  // The resolver ABI is loosened here: viem cannot narrow a function name that is itself a type parameter.
  const abi = permissionedResolverAbi as Abi;
  const call = encodeFunctionData({ abi, functionName: fn as string, args: [node, arg] });
  try {
    const [result] = (await client.readContract({
      address: opts.universalResolver ?? (SEPOLIA_ENS.universalResolver as Hex),
      abi: universalResolverAbi,
      functionName: "resolve",
      args: [dnsEncode(name), call],
    })) as readonly [Hex, Hex];
    return decodeFunctionResult({ abi, functionName: fn as string, data: result }) as Hex | string;
  } catch {
    return null;
  }
}

export const readText = (client: ReadClient, name: string, key: string, opts: ResolveOptions = {}) =>
  read(client, normalize(name), "text", key, opts).then((v) => (typeof v === "string" && v.length ? v : null));

export const readAddress = (client: ReadClient, name: string, coinType: bigint, opts: ResolveOptions = {}) =>
  read(client, normalize(name), "addr", coinType, opts).then((v) => (typeof v === "string" && v !== "0x" ? (v as Hex) : null));

export const readData = (client: ReadClient, name: string, key: string, opts: ResolveOptions = {}) =>
  read(client, normalize(name), "data", key, opts).then((v) => (typeof v === "string" && v !== "0x" ? (v as Hex) : null));

export interface ResolvedAgent {
  name: string;
  context: AgentContext | null;
  endpoint: string | null;
  mcpEndpoint: string | null;
  status: AgentStatus | null;
  /** The Hedera account from the ENSIP-11 address record: who gets paid. */
  payTo: string | null;
  paymentPreference: InteropAddress[] | null;
  /** ENSIP-28: the accounts the name lists on the payee's chain, each with whether its consent verifies. */
  ownedAccounts: OwnedAccount[];
  /** Whether the payee is one of the verified owned accounts; null when not checked. */
  payeeConsented: boolean | null;
  /** ENSIP-25: each ERC-8004 entry agent-context claims, checked from the name and (with a chain client) the registry. */
  registrations: RegistrationCheck[];
  /** Why this name cannot be hired as it stands; empty when its records agree with each other. */
  problems: string[];
}

/** ENSIP-28: the accounts listed under accounts[<chainId>], each checked against its own consent record. */
export async function readOwnedAccounts(client: ReadClient, name: string, chainId: number, opts: ResolveOptions = {}): Promise<OwnedAccount[]> {
  const n = normalize(name);
  const listing = await readData(client, n, accountsKey(chainId), opts);
  if (!listing) return [];
  let accounts: Hex[];
  try {
    accounts = decodeAccounts(listing);
  } catch {
    return [];
  }
  return Promise.all(
    accounts.map(async (account) => {
      const proof = await readData(client, n, accountProofKey(chainId, account), opts);
      return verifyConsent(n, chainId, account, proof, {
        now: opts.identity?.now,
        accountClient: opts.identity?.chainClient,
      });
    }),
  );
}

/**
 * Reads an agent's records from ENS and checks them against each other: the payee in its context must be its ENSIP-11
 * payment address, and its payment preference must name the asset it prices in. A name with problems is not hireable.
 */
export async function resolveAgent(client: ReadClient, name: string, opts: ResolveOptions = {}): Promise<ResolvedAgent> {
  const n = normalize(name);
  const [rawContext, endpoint, mcpEndpoint, status, pref] = await Promise.all([
    readText(client, n, TEXT.context, opts),
    readText(client, n, TEXT.endpointWeb, opts),
    readText(client, n, TEXT.endpointMcp, opts),
    readText(client, n, TEXT.status, opts),
    readData(client, n, DATA.paymentPreference, opts),
  ]);
  const problems: string[] = [];
  const context = rawContext ? parseContext(rawContext) : null;
  if (!rawContext) problems.push("no agent-context record");
  else if (!context) problems.push("agent-context is not a valid Autark agent description");

  let payTo: string | null = null;
  let paymentPreference: InteropAddress[] | null = null;
  if (context) {
    let chainId: number | null = null;
    try {
      chainId = hederaChainId(context.network);
    } catch {
      problems.push(`unsupported network ${context.network}`);
    }
    if (chainId) {
      const evm = await readAddress(client, n, coinTypeForChain(chainId), opts);
      payTo = evm ? evmToHedera(evm) : null;
      if (!evm) problems.push(`no payment address for chain ${chainId}`);
      else if (!payTo) problems.push(`payment address ${evm} is not a Hedera account address`);
      else if (payTo !== context.payTo) problems.push(`payment address is ${payTo} but agent-context says ${context.payTo}`);

      if (pref) {
        try {
          paymentPreference = decodeErc7930List(pref);
          const wanted = context.asset === "0.0.0" ? null : hederaToEvm(context.asset).toLowerCase();
          const ok = paymentPreference.some((e) => e.chainId === chainId && (wanted ? e.address?.toLowerCase() === wanted : e.address === null));
          if (!ok) problems.push(`payment-preference does not include ${context.asset} on chain ${chainId}`);
        } catch (err) {
          problems.push(`payment-preference is malformed: ${(err as Error).message}`);
        }
      }
    }
  }
  if (!endpoint) problems.push("no agent-endpoint[web] record");
  if (status && status !== "active") problems.push(`status is ${status}`);

  // ENSIP-28: who the name says it owns, and whether the account it is paid into agreed to that.
  const id = opts.identity;
  let ownedAccounts: OwnedAccount[] = [];
  let payeeConsented: boolean | null = null;
  if (context) {
    let chainId: number | null = null;
    try {
      chainId = hederaChainId(context.network);
    } catch {
      chainId = null;
    }
    if (chainId) ownedAccounts = await readOwnedAccounts(client, n, chainId, opts);
    if (payTo && id?.payeeEvm) {
      const evm = await id.payeeEvm(payTo); // a failed lookup throws: an outage, not a verdict
      payeeConsented = !!evm && ownedAccounts.some((a) => a.verified && a.address.toLowerCase() === evm.toLowerCase());
      if (!payeeConsented && id.requirePayeeConsent)
        problems.push(
          evm
            ? `payee ${payTo} has not consented to ${n} (no valid ENSIP-28 proof for ${evm.toLowerCase()})`
            : `payee ${payTo} has no EVM address, so it cannot consent to ${n}`,
        );
    }
  }

  // ENSIP-25: each registry entry agent-context claims, from the name and back from the registry.
  const agentChain = context ? HEDERA_CHAIN_ID[context.network as keyof typeof HEDERA_CHAIN_ID] : undefined;
  const registrations: RegistrationCheck[] = await Promise.all(
    (context?.registrations ?? []).map(async (r) => {
      const parsed = parseAgentRegistryId(r.agentRegistry);
      const record = parsed ? await readText(client, n, registrationKey(parsed.chainId, parsed.registry, r.agentId), opts) : null;
      // The chain client reads the registry only when it lives on the agents' own chain.
      const registryClient = parsed && parsed.chainId === agentChain ? id?.chainClient : undefined;
      return checkRegistration(n, r, record, registryClient, id?.fetch);
    }),
  );

  return {
    name: n,
    context,
    endpoint,
    mcpEndpoint,
    status: (status as AgentStatus | null) ?? null,
    payTo,
    paymentPreference,
    ownedAccounts,
    payeeConsented,
    registrations,
    problems,
  };
}

/** The fleet: the labels the parent name lists in `agent-fleet`, each resolved. */
export async function listFleet(client: ReadClient, parent: string, opts: ResolveOptions = {}): Promise<ResolvedAgent[]> {
  const raw = await readText(client, parent, TEXT.fleet, opts);
  let labels: string[] = [];
  try {
    const v = raw ? JSON.parse(raw) : [];
    labels = Array.isArray(v) ? v.filter((l): l is string => typeof l === "string" && /^[a-z0-9-]+$/.test(l)) : [];
  } catch {
    labels = [];
  }
  return Promise.all(labels.map((l) => resolveAgent(client, `${l}.${parent}`, opts)));
}

