import { createPublicClient, createWalletClient, http, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { rpcUrl } from "./env.js";

export function makeClients(ownerKey: Hex, broadcasterKey: Hex) {
  const transport = http(rpcUrl());
  const owner = privateKeyToAccount(ownerKey);
  const broadcaster = privateKeyToAccount(broadcasterKey);
  const publicClient = createPublicClient({ chain: sepolia, transport });
  const ownerWallet = createWalletClient({ account: owner, chain: sepolia, transport });
  const broadcasterWallet = createWalletClient({ account: broadcaster, chain: sepolia, transport });
  return { publicClient, ownerWallet, broadcasterWallet, owner, broadcaster, chain: sepolia };
}
