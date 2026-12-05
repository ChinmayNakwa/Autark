import { type AgentContext, HEDERA_CHAIN_ID, TEXT, agentRecords, permissionedResolverAbi, recordCalls, signConsent, textCall } from "@autark/ens";
import { createPublicClient, createWalletClient, type Hex, http, type LocalAccount } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { config } from "../config.js";
import { payeeEvm } from "../registry/ens.js";
import type { Service } from "../registry/store.js";

/**
 * Every ENS write the spawn / prune loop makes goes through one writer: a `multicall` on the fleet's resolver, signed
 * with ENS_ADMIN_KEY once a person has approved the proposal. This is the seam a Bloxchain governed account replaces:
 * the same calls, sent as a request the account's approver signs off instead of by the admin key directly.
 */

export class EnsWriteError extends Error {
  constructor(
    message: string,
    readonly hash: Hex | null,
  ) {
    super(message);
  }
}

/** Sends the resolver calls in one transaction and returns its hash once confirmed. */
export type FleetWriter = (calls: Hex[], what: string) => Promise<Hex>;

const sepoliaWriter: FleetWriter = async (calls) => {
  if (!config.ens.adminKey || !config.ens.resolver) throw new EnsWriteError("ENS_ADMIN_KEY and ENS_RESOLVER must be set", null);
  const account = privateKeyToAccount(config.ens.adminKey as Hex);
  const transport = http(config.ens.rpc, { timeout: 30_000 });
  const pub = createPublicClient({ chain: sepolia, transport });
  const wallet = createWalletClient({ chain: sepolia, transport, account });
  // Simulated first: a write the resolver would refuse is never sent.
  const { request } = await pub.simulateContract({
    address: config.ens.resolver as Hex,
    abi: permissionedResolverAbi,
    functionName: "multicall",
    args: [calls],
    account,
  });
  const hash = await wallet.writeContract(request);
  try {
    const r = await pub.waitForTransactionReceipt({ hash, timeout: 180_000 });
    if (r.status !== "success") throw new EnsWriteError("reverted", hash);
  } catch (err: any) {
    throw err instanceof EnsWriteError ? err : new EnsWriteError(`sent, not confirmed: ${String(err?.message ?? err).slice(0, 120)}`, hash);
  }
  return hash;
};

let writer: FleetWriter = sepoliaWriter;
/** Tests swap in a writer without a chain. */
export function setFleetWriter(w: FleetWriter | null) {
  writer = w ?? sepoliaWriter;
}
export const writeFleet: FleetWriter = (calls, what) => writer(calls, what);

export const etherscanTx = (hash: string) => `https://sepolia.etherscan.io/tx/${hash}`;

/** The resolver call that sets the parent's `agent-fleet` list. */
export const fleetListCall = (labels: string[], parent = config.ens.parent): Hex => textCall(parent, TEXT.fleet, JSON.stringify(labels));

/** Where the name's endpoint record points: the listing's path on the fleet's public origin. */
export function publicEndpoint(service: Pick<Service, "endpoint">): string {
  const base = (config.ensEndpointBase || config.publicBaseUrl).replace(/\/$/, "");
  return base + new URL(service.endpoint).pathname;
}

const CONSENT_DAYS = 365;

/**
 * The resolver calls that make `name` stand for `service`: its context, public endpoint, payee and payment preference,
 * status `active`, and the payee's own ENSIP-28 consent to the name, signed with `signer`. The signer must be the
 * payee account's key: a name pointed at an account that never agreed to it cannot be hired.
 */
export async function listingRecordCalls(name: string, service: Service, signer: LocalAccount, nowSec = Math.floor(Date.now() / 1000)): Promise<Hex[]> {
  const evm = await payeeEvm(service.payTo);
  if (!evm || evm.toLowerCase() !== signer.address.toLowerCase())
    throw new Error(`the key held for ${service.id} is not the key of its payee ${service.payTo}, so it cannot consent to ${name}`);
  const chainId = HEDERA_CHAIN_ID[service.network as keyof typeof HEDERA_CHAIN_ID];
  if (!chainId) throw new Error(`${service.id} is on ${service.network}, which ENS records cannot name`);
  const context: AgentContext = {
    id: service.id,
    name: service.name,
    description: service.description,
    category: service.category,
    method: service.method,
    price: service.price,
    network: service.network,
    asset: service.asset,
    payTo: service.payTo,
    inputSchema: service.inputSchema,
    outputSchema: service.outputSchema,
  };
  const proof = await signConsent(signer, { name, accountChainId: chainId, expiresAt: BigInt(nowSec + CONSENT_DAYS * 86_400) });
  const records = agentRecords({
    ...context,
    endpoint: publicEndpoint(service),
    status: "active",
    owned: { chainId, proofs: [{ account: signer.address, proof }] },
  });
  return recordCalls(name, records);
}
