/**
 * Mint one BasicAccount on Sepolia for the Autark Warden demo.
 * Does NOT touch Hedera, ENS_ADMIN_KEY, or live fleet roles.
 *
 * Needs BLOXCHAIN_DEPLOYER_KEY in apps/api/.env (MetaMask key for the funded Sepolia address).
 */
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { parseEther, formatEther, type Address, type Hex } from "viem";
import official from "@bloxchain/contracts/official-deployed-addresses.json" with { type: "json" };
import {
  BasicFactory,
  resolveOfficialNetwork,
  assertNetworkIsOfficial,
  getOfficialBasicMint,
  basicFactorySendGasLimit,
  assertOwnedAccount,
  type OfficialAddressesFile,
} from "@bloxchain/sdk";
import { loadEnvFiles, requireHexKey } from "../src/env.js";
import { makeClients } from "../src/clients.js";
import { readState, writeState, STATE_PATH } from "../src/state.js";

loadEnvFiles();

const ownerKey = requireHexKey("BLOXCHAIN_DEPLOYER_KEY");
const ownerAccount = privateKeyToAccount(ownerKey);

let state = readState();
let broadcasterKey: Hex;
let recoveryKey: Hex;

if (state?.broadcasterKey && state?.recoveryKey && state.ownerAddress === ownerAccount.address) {
  broadcasterKey = state.broadcasterKey;
  recoveryKey = state.recoveryKey;
  console.log("Reusing broadcaster/recovery keys from", STATE_PATH);
} else {
  broadcasterKey = generatePrivateKey();
  recoveryKey = generatePrivateKey();
}

const { publicClient, ownerWallet, owner, broadcaster } = makeClients(ownerKey, broadcasterKey);
const recovery = privateKeyToAccount(recoveryKey);

// Persist keys before mint so a failed attempt does not orphan funded broadcasters.
state = {
  network: "sepolia",
  ownerAddress: owner.address,
  broadcasterAddress: broadcaster.address,
  recoveryAddress: recovery.address,
  broadcasterKey,
  recoveryKey,
  account: state?.account,
  token: state?.token,
  otherToken: state?.otherToken,
  mintedAt: state?.mintedAt,
};
writeState(state);

const bal = await publicClient.getBalance({ address: owner.address });
console.log(`Owner ${owner.address} balance: ${formatEther(bal)} ETH`);
if (bal < parseEther("0.01")) {
  throw new Error("Owner needs more Sepolia ETH (want ≥0.01 for mint + funding broadcaster).");
}

// Fund broadcaster so it can pay gas for config + demo txs.
const bBal = await publicClient.getBalance({ address: broadcaster.address });
if (bBal < parseEther("0.005")) {
  const hash = await ownerWallet.sendTransaction({
    to: broadcaster.address,
    value: parseEther("0.01"),
    chain: ownerWallet.chain,
    account: owner,
  });
  await publicClient.waitForTransactionReceipt({ hash });
  console.log(`Funded broadcaster ${broadcaster.address} with 0.01 ETH (${hash})`);
} else {
  console.log(`Broadcaster ${broadcaster.address} already funded (${formatEther(bBal)} ETH)`);
}

if (state.account) {
  console.log(`Already minted account ${state.account} — skipping mint. Delete ${STATE_PATH} to remint.`);
  process.exit(0);
}

const network = resolveOfficialNetwork(official as unknown as OfficialAddressesFile, 11155111);
assertNetworkIsOfficial(network);
const { factory: factoryAddress } = getOfficialBasicMint(network);
const factory = new BasicFactory(
  publicClient,
  ownerWallet,
  factoryAddress,
  ownerWallet.chain!,
  basicFactorySendGasLimit(network),
);

console.log("Minting BasicAccount via BasicFactory", factoryAddress, "…");
// Public Sepolia RPCs often false-fail eth_call at 100M gas; the on-chain mint succeeds.
const mint = await factory.cloneBlox(
  {
    initialOwner: owner.address,
    broadcaster: broadcaster.address,
    recovery: recovery.address,
    timeLockPeriodSec: 86_400n,
  },
  { from: owner.address, simulationMode: "skip" },
);
const receipt = await mint.wait();
if (receipt.status !== "success") throw new Error(`Mint tx reverted: ${mint.hash}`);
const minted = factory.cloneAddressFromReceipt(receipt) as Address | null;
if (!minted) throw new Error("No account address in mint receipt");
await assertOwnedAccount(publicClient, minted, owner.address);

state = {
  ...state,
  account: minted,
  mintedAt: new Date().toISOString(),
};
writeState(state);

console.log("\nMinted Warden account:", minted);
console.log("Explorer:", `https://sepolia.etherscan.io/address/${minted}`);
console.log("State saved to", STATE_PATH, "(gitignored — contains keys)");
console.log("\nNext: npm run demo -w @autark/governance");
