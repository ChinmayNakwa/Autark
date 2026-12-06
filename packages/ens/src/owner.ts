import { type Address, type PublicClient, keccak256, stringToBytes, zeroAddress } from "viem";
import { normalize } from "viem/ens";
import { registryAbi } from "./abi.js";
import { SEPOLIA_ENS } from "./deployments.js";

export interface NameOwner {
  owner: Address;
  /** Unix seconds. */
  expiresAt: number;
}

/**
 * Who owns a second-level `.eth` name in the ENSv2 registry on Sepolia: the holder of its registry token.
 * Null when the name is not a `<label>.eth` name, was never registered, has expired, or has no holder. The token id is
 * not the label hash (it carries a version), so it is asked of the registry (`getTokenId`) before `ownerOf`.
 */
export async function ownerOfEthName(client: Pick<PublicClient, "readContract">, name: string, nowMs = Date.now()): Promise<NameOwner | null> {
  let parts: string[];
  try {
    parts = normalize(name).split(".");
  } catch {
    return null;
  }
  if (parts.length !== 2 || parts[1] !== "eth" || !parts[0]) return null;
  const labelhash = BigInt(keccak256(stringToBytes(parts[0])));
  const registry = SEPOLIA_ENS.ethRegistry;

  const expiry = Number(await client.readContract({ address: registry, abi: registryAbi, functionName: "getExpiry", args: [labelhash] }));
  if (!expiry || expiry * 1000 <= nowMs) return null;
  const tokenId = await client.readContract({ address: registry, abi: registryAbi, functionName: "getTokenId", args: [labelhash] });
  const owner = await client.readContract({ address: registry, abi: registryAbi, functionName: "ownerOf", args: [tokenId] });
  return owner === zeroAddress ? null : { owner, expiresAt: expiry };
}
