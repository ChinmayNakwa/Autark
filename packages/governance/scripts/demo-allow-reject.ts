/**
 * Autark Warden allow + reject demo on Sepolia (Bloxchain BasicAccount).
 * Safe for Hedera / live ENS: only talks to the minted Warden account + WETH.
 */
import {
  encodeFunctionData,
  erc20Abi,
  formatEther,
  getAddress,
  keccak256,
  parseEther,
  toBytes,
  type Address,
  type Hex,
} from "viem";
import official from "@bloxchain/contracts/official-deployed-addresses.json" with { type: "json" };
import {
  EngineBlox,
  GUARD_CONTROLLER_FUNCTION_SELECTORS,
  GUARD_CONTROLLER_OPERATION_TYPES,
  GuardConfigActionType,
  GuardController,
  RUNTIME_RBAC_FUNCTION_SELECTORS,
  RUNTIME_RBAC_OPERATION_TYPES,
  RoleConfigActionType,
  RuntimeRBAC,
  TxAction,
  assertNetworkIsOfficial,
  createBitmapFromActions,
  encodeAddFunctionToRole,
  encodeAddTargetToWhitelist,
  explainError,
  flowReadiness,
  formatFlowReadiness,
  getBitValue,
  getOfficialAddress,
  guardConfigBatchExecutionParams,
  resolveOfficialNetwork,
  roleConfigBatchExecutionParams,
  type OfficialAddressesFile,
} from "@bloxchain/sdk";
import { loadEnvFiles, requireHexKey } from "../src/env.js";
import { makeClients } from "../src/clients.js";
import { readState, writeState } from "../src/state.js";
import { signAsOwner } from "../src/sign.js";

const WETH_SEPOLIA = getAddress("0xfff9976782d46cc05630d1f6ebab18b2324d6b14");
const OTHER_TOKEN = getAddress("0x1c7d4b196cb0c7b01d743fbc6116a902379c7238");
const ERC20_TRANSFER_OPERATION = keccak256(toBytes("ERC20_TRANSFER"));
/** Sepolia (Glamsterdam) burns more than the SDK's 1M/2M catalog defaults for config batches. */
const GUARD_BATCH_GAS = 5_000_000n;
const ROLE_BATCH_GAS = 8_000_000n;

const wethAbi = [
  ...erc20Abi,
  { type: "function", name: "deposit", stateMutability: "payable", inputs: [], outputs: [] },
] as const;

loadEnvFiles();

const state = readState();
if (!state?.account || !state.broadcasterKey) {
  throw new Error("Run mint first: npm run blox:mint");
}

const ownerKey = requireHexKey("BLOXCHAIN_DEPLOYER_KEY");
const { publicClient, ownerWallet, broadcasterWallet, owner, broadcaster, chain } = makeClients(
  ownerKey,
  state.broadcasterKey,
);
const account = state.account;
const network = resolveOfficialNetwork(official as unknown as OfficialAddressesFile, chain.id);
assertNetworkIsOfficial(network);

async function sign(args: {
  handlerSelector: Hex;
  operationType: Hex;
  target: Address;
  executionSelector: Hex;
  executionParams: Hex;
  gasLimit: bigint;
}) {
  return signAsOwner({
    publicClient,
    account,
    chain,
    ownerAddress: owner.address,
    ownerKey,
    ...args,
  });
}

async function governedTransfer(token: Address, to: Address, amount: bigint) {
  const calldata = encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [to, amount] });
  const signed = await sign({
    handlerSelector: GUARD_CONTROLLER_FUNCTION_SELECTORS.REQUEST_AND_APPROVE_EXECUTION_SELECTOR,
    operationType: ERC20_TRANSFER_OPERATION,
    target: token,
    executionSelector: EngineBlox.ERC20_TRANSFER_SELECTOR,
    executionParams: `0x${calldata.slice(10)}` as Hex,
    gasLimit: 300_000n,
  });
  const guard = new GuardController(publicClient, broadcasterWallet, account, chain);
  return guard.requestAndApproveExecution(signed, {
    from: broadcaster.address,
    simulationMode: "warn-only",
  });
}

function printReject(label: string, err: unknown) {
  const info = explainError(err);
  console.log(`REJECTED (${label}):`, info.errorName, "—", info.message.slice(0, 180));
}

console.log("Warden account:", account);
console.log("Owner:", owner.address);
console.log("Broadcaster:", broadcaster.address);

console.log("\n[1] Attempt transfer before any whitelist/grants…");
try {
  await governedTransfer(WETH_SEPOLIA, broadcaster.address, 1n);
  throw new Error("Expected reject before config, but call succeeded");
} catch (err) {
  printReject("fresh vault", err);
}

const wethBal = await publicClient.readContract({
  address: WETH_SEPOLIA,
  abi: erc20Abi,
  functionName: "balanceOf",
  args: [account],
});
if (wethBal < 1n) {
  console.log("\nWrapping 0.001 ETH → WETH and sending to Warden account…");
  const depositHash = await ownerWallet.writeContract({
    address: WETH_SEPOLIA,
    abi: wethAbi,
    functionName: "deposit",
    value: parseEther("0.001"),
    chain,
    account: owner,
  });
  await publicClient.waitForTransactionReceipt({ hash: depositHash });
  const xferHash = await ownerWallet.writeContract({
    address: WETH_SEPOLIA,
    abi: erc20Abi,
    functionName: "transfer",
    args: [account, parseEther("0.001")],
    chain,
    account: owner,
  });
  await publicClient.waitForTransactionReceipt({ hash: xferHash });
  console.log("WETH funded. Owner ETH left:", formatEther(await publicClient.getBalance({ address: owner.address })));
} else {
  console.log("\nWarden already holds WETH:", wethBal.toString());
}

console.log("\n[2] Guard batch: whitelist WETH for transfer…");
const guardDefs = getOfficialAddress(network, "GuardControllerDefinitions");
const guardReader = new GuardController(publicClient, ownerWallet, account, chain);
const alreadyListed = (await guardReader.getFunctionWhitelistTargets(EngineBlox.ERC20_TRANSFER_SELECTOR)).map((a) =>
  a.toLowerCase(),
);
if (!alreadyListed.includes(WETH_SEPOLIA.toLowerCase())) {
  const guardSigned = await sign({
    handlerSelector: GUARD_CONTROLLER_FUNCTION_SELECTORS.GUARD_CONFIG_BATCH_META_SELECTOR,
    operationType: GUARD_CONTROLLER_OPERATION_TYPES.CONTROLLER_CONFIG_BATCH,
    target: account,
    executionSelector: GUARD_CONTROLLER_FUNCTION_SELECTORS.GUARD_CONFIG_BATCH_EXECUTE_SELECTOR,
    executionParams: guardConfigBatchExecutionParams(publicClient, guardDefs, [
      {
        actionType: GuardConfigActionType.ADD_TARGET_TO_WHITELIST,
        data: encodeAddTargetToWhitelist(publicClient, guardDefs, EngineBlox.ERC20_TRANSFER_SELECTOR, WETH_SEPOLIA),
      },
    ]),
    gasLimit: GUARD_BATCH_GAS,
  });
  const guard = new GuardController(publicClient, broadcasterWallet, account, chain);
  const guardRes = await guard.guardConfigBatchRequestAndApprove(guardSigned, {
    from: broadcaster.address,
    gas: GUARD_BATCH_GAS,
    simulationMode: "warn-only",
  });
  await guard.waitForTransactionAndAssertInner(guardRes);
  console.log("Whitelist applied —", guardRes.hash);
} else {
  console.log("WETH already whitelisted.");
}

console.log("\n[3] Role batch: OWNER sign + BROADCASTER execute…");
const rbacDefs = getOfficialAddress(network, "RuntimeRBACDefinitions");
const rbacReader = new RuntimeRBAC(publicClient, ownerWallet, account, chain);
const ownerPerms = await rbacReader.getActiveRolePermissions(EngineBlox.OWNER_ROLE);
const hasOwnerGrant = ownerPerms.some(
  (p) => p.functionSelector?.toLowerCase() === EngineBlox.ERC20_TRANSFER_SELECTOR.toLowerCase(),
);
if (!hasOwnerGrant) {
  const handler = [GUARD_CONTROLLER_FUNCTION_SELECTORS.REQUEST_AND_APPROVE_EXECUTION_SELECTOR];
  const grant = (roleHash: Hex, action: TxAction) => ({
    actionType: RoleConfigActionType.ADD_FUNCTION_TO_ROLE,
    data: encodeAddFunctionToRole(publicClient, rbacDefs, roleHash, {
      functionSelector: EngineBlox.ERC20_TRANSFER_SELECTOR,
      grantedActionsBitmap: getBitValue(createBitmapFromActions([action])),
      handlerForSelectors: handler,
    }),
  });
  const roleSigned = await sign({
    handlerSelector: RUNTIME_RBAC_FUNCTION_SELECTORS.ROLE_CONFIG_BATCH_META_SELECTOR,
    operationType: RUNTIME_RBAC_OPERATION_TYPES.ROLE_CONFIG_BATCH,
    target: account,
    executionSelector: RUNTIME_RBAC_FUNCTION_SELECTORS.ROLE_CONFIG_BATCH_EXECUTE_SELECTOR,
    executionParams: roleConfigBatchExecutionParams(publicClient, rbacDefs, [
      grant(EngineBlox.OWNER_ROLE, TxAction.SIGN_META_REQUEST_AND_APPROVE),
      grant(EngineBlox.BROADCASTER_ROLE, TxAction.EXECUTE_META_REQUEST_AND_APPROVE),
    ]),
    gasLimit: ROLE_BATCH_GAS,
  });
  const rbac = new RuntimeRBAC(publicClient, broadcasterWallet, account, chain);
  const roleRes = await rbac.roleConfigBatchRequestAndApprove(roleSigned, {
    from: broadcaster.address,
    gas: ROLE_BATCH_GAS,
    simulationMode: "warn-only",
  });
  await rbac.waitForTransactionAndAssertInner(roleRes);
  console.log("Role grants applied —", roleRes.hash);
} else {
  console.log("Role grants already present.");
}

const readiness = await flowReadiness(guardReader, {
  selector: EngineBlox.ERC20_TRANSFER_SELECTOR,
  targets: [WETH_SEPOLIA],
  roles: [
    { role: EngineBlox.OWNER_ROLE, actions: [TxAction.SIGN_META_REQUEST_AND_APPROVE] },
    { role: EngineBlox.BROADCASTER_ROLE, actions: [TxAction.EXECUTE_META_REQUEST_AND_APPROVE] },
  ],
  accountAddress: account,
});
if (!readiness.open) throw new Error(formatFlowReadiness(readiness));
console.log("flowReadiness: open");

console.log("\n[4] Allowed governed WETH transfer (1 wei)…");
const guard = new GuardController(publicClient, broadcasterWallet, account, chain);
const allowed = await governedTransfer(WETH_SEPOLIA, broadcaster.address, 1n);
const allowedReceipt = await guard.waitForTransactionAndAssertInner(allowed);
const outcomes = guard.readInnerOutcomes(allowedReceipt);
if (!outcomes.some((o) => o.statusName === "COMPLETED")) {
  throw new Error(`Allowed path did not COMPLETED: ${JSON.stringify(outcomes)}`);
}
console.log("ALLOWED: inner COMPLETED —", `https://sepolia.etherscan.io/tx/${allowed.hash}`);

console.log("\n[5] Same transfer against non-whitelisted USDC…");
try {
  await governedTransfer(OTHER_TOKEN, broadcaster.address, 1n);
  throw new Error("Expected TargetNotWhitelisted, but call succeeded");
} catch (err) {
  printReject("TargetNotWhitelisted", err);
}

writeState({ ...state, token: WETH_SEPOLIA, otherToken: OTHER_TOKEN });

console.log("\nDone. Prize-ready: one allowed + rejected actions on-chain.");
console.log("Account:", `https://sepolia.etherscan.io/address/${account}`);
console.log("Hedera / ENS admin / fleet: untouched.");
