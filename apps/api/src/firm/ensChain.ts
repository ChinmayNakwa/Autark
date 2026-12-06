import { ALL_RESOLVER_ROLES, SEPOLIA_ENS, permissionedResolverAbi, verifiableFactoryAbi } from "@autark/ens";
import { createPublicClient, createWalletClient, encodeFunctionData, type Hex, http, keccak256, parseAbi, toHex, zeroAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { config } from "../config.js";
import { EnsWriteError } from "../fleet/ensWrite.js";

/**
 * A firm's name as its own entry in the sub-registry attached to ENS_PARENT_NAME (scripts/ens-subregistry.ts): a label of
 * its own, served by a resolver of its own, so no firm's records can be reached through another firm's name (proved on
 * autark-lab.eth, scripts/ens-spike.ts). The platform signs and pays for both transactions; the resolver's roles go to the
 * owner (the user's wallet when it is an EVM address) and to the platform, which writes the records.
 */
export interface FirmChain {
  /** Deploys the firm's resolver and registers `label` in the sub-registry. */
  provision(label: string, name: string, owner: string): Promise<{ resolver: Hex; tx: Hex }>;
  /** Sends the calls to the firm's own resolver in one transaction. */
  write(resolver: Hex, calls: Hex[], what: string): Promise<Hex>;
}

const subAbi = parseAbi(["function register(string label, address owner, address registry, address resolver, uint256 roleBitmap, uint64 expiry) returns (uint256)"]);
const YEAR = 365n * 86_400n;

const clients = () => {
  if (!config.ens.adminKey || !config.ens.subregistry) throw new EnsWriteError("ENS_ADMIN_KEY and ENS_SUBREGISTRY must be set", null);
  const account = privateKeyToAccount(config.ens.adminKey as Hex);
  const transport = http(config.ens.rpc, { timeout: 30_000 });
  return { account, pub: createPublicClient({ chain: sepolia, transport }), wallet: createWalletClient({ chain: sepolia, transport, account }) };
};

async function confirm(pub: ReturnType<typeof clients>["pub"], hash: Hex) {
  try {
    const r = await pub.waitForTransactionReceipt({ hash, timeout: 180_000 });
    if (r.status !== "success") throw new EnsWriteError("reverted", hash);
  } catch (err: any) {
    throw err instanceof EnsWriteError ? err : new EnsWriteError(`sent, not confirmed: ${String(err?.message ?? err).slice(0, 120)}`, hash);
  }
}

const sepoliaChain: FirmChain = {
  async provision(label, name, owner) {
    const { account, pub, wallet } = clients();
    const ownerAddr = /^0x[0-9a-fA-F]{40}$/.test(owner) ? (owner as Hex) : account.address;
    const salt = BigInt(keccak256(toHex(`autark-firm:${name}`)));
    const resolver = await pub.readContract({ address: SEPOLIA_ENS.verifiableFactory, abi: verifiableFactoryAbi, functionName: "predictProxyAddress", args: [account.address, salt] });
    if (!(await pub.getCode({ address: resolver }))) {
      const grants = [{ account: account.address, roleBitmap: ALL_RESOLVER_ROLES }];
      if (ownerAddr.toLowerCase() !== account.address.toLowerCase()) grants.push({ account: ownerAddr, roleBitmap: ALL_RESOLVER_ROLES });
      const init = encodeFunctionData({ abi: permissionedResolverAbi, functionName: "initialize", args: [grants, []] });
      const { request } = await pub.simulateContract({ address: SEPOLIA_ENS.verifiableFactory, abi: verifiableFactoryAbi, functionName: "deployProxy", args: [SEPOLIA_ENS.permissionedResolverImpl, salt, init], account });
      await confirm(pub, await wallet.writeContract(request));
    }
    const expiry = BigInt(Math.floor(Date.now() / 1000)) + YEAR;
    const { request } = await pub.simulateContract({ address: config.ens.subregistry as Hex, abi: subAbi, functionName: "register", args: [label, ownerAddr, zeroAddress, resolver, 0n, expiry], account });
    const tx = await wallet.writeContract(request);
    await confirm(pub, tx);
    return { resolver, tx };
  },
  async write(resolver, calls) {
    const { account, pub, wallet } = clients();
    const { request } = await pub.simulateContract({ address: resolver, abi: permissionedResolverAbi, functionName: "multicall", args: [calls], account });
    const hash = await wallet.writeContract(request);
    await confirm(pub, hash);
    return hash;
  },
};

let chain: FirmChain = sepoliaChain;
/** Tests swap in a chain without a network. */
export function setFirmChain(c: FirmChain | null) {
  chain = c ?? sepoliaChain;
}
export const firmChain = (): FirmChain => chain;
