import { encodeFunctionData, formatUnits, parseAbi, type Address, type Hex } from "viem";
import { cfoAccount, cfoSigner, hashscanTx, publicClient, type Signer, tinybarsToWei } from "./evm.js";

/**
 * Bonzo Lend on Hedera testnet (an Aave v2 fork). The CFO supplies idle HBAR as WHBAR and withdraws it again.
 * Addresses from https://docs.bonzo.finance/hub/developer/bonzo-lend/lend-contracts (testnet column).
 *
 * On testnet Bonzo's WETHGateway has no WHBAR set and its price oracle reverts, so HBAR is wrapped through
 * SaucerSwap's WHBAR contract and supplied to the LendingPool directly. Aave v2 deposits and withdrawals of an
 * account with no borrows never read the oracle, so both still work.
 */
export const BONZO = {
  lendingPool: "0xf67DBe9bD1B331cA379c44b5562EAa1CE831EbC2" as Address,
  dataProvider: "0x121A2AFFA5f595175E60E01EAeF0deC43Cc3b024" as Address,
  oracle: "0x9B940a1e60D652bCaf09C1d2224d1A4a544FDFb0" as Address,
};

/** SaucerSwap's WHBAR: the contract 0.0.15057 wraps HBAR into the HTS token 0.0.15058 (8 decimals). */
export const WHBAR = {
  contract: "0x0000000000000000000000000000000000003ad1" as Address,
  token: "0x0000000000000000000000000000000000003aD2" as Address,
  tokenId: "0.0.15058",
};

const poolAbi = parseAbi([
  "function deposit(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)",
  "function withdraw(address asset, uint256 amount, address to) returns (uint256)",
  "function paused() view returns (bool)",
]);
const dataAbi = parseAbi([
  "function getReserveTokensAddresses(address asset) view returns (address aToken, address stableDebt, address variableDebt)",
  "function getReserveData(address asset) view returns (uint256 availableLiquidity, uint256 totalStableDebt, uint256 totalVariableDebt, uint256 liquidityRate, uint256 variableBorrowRate, uint256 stableBorrowRate, uint256 averageStableBorrowRate, uint256 liquidityIndex, uint256 variableBorrowIndex, uint40 lastUpdateTimestamp)",
  "function getReserveConfigurationData(address asset) view returns (uint256 decimals, uint256 ltv, uint256 liquidationThreshold, uint256 liquidationBonus, uint256 reserveFactor, bool usageAsCollateralEnabled, bool borrowingEnabled, bool stableBorrowRateEnabled, bool isActive, bool isFrozen)",
  "function getUserReserveData(address asset, address user) view returns (uint256 currentATokenBalance, uint256 currentStableDebt, uint256 currentVariableDebt, uint256 principalStableDebt, uint256 scaledVariableDebt, uint256 stableBorrowRate, uint256 liquidityRate, uint40 stableRateLastUpdated, bool usageAsCollateralEnabled)",
]);
const oracleAbi = parseAbi(["function getAssetPrice(address asset) view returns (uint256)"]);
const erc20Abi = parseAbi([
  "function approve(address spender, uint256 amount) returns (bool)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function balanceOf(address owner) view returns (uint256)",
]);
const whbarAbi = parseAbi(["function deposit() payable", "function withdraw(uint256 wad)"]);

export interface BonzoReserve {
  asset: Address;
  aToken: Address;
  /** WHBAR the pool holds and could pay out right now, in tinybars. */
  availableLiquidity: bigint;
  totalDebt: bigint;
  /** Borrowed share of everything supplied, 0..100. */
  utilizationPct: number;
  supplyApyPct: number;
  active: boolean;
  frozen: boolean;
  paused: boolean;
  /** Bonzo's own oracle answer for WHBAR; on testnet it usually reverts. */
  oracle: { ok: true; priceUsd: number } | { ok: false; error: string };
}

const RAY = 10n ** 27n;

export async function readBonzoReserve(asset: Address = WHBAR.token): Promise<BonzoReserve> {
  const c = publicClient();
  const [tokens, data, conf, paused, oracle] = await Promise.all([
    c.readContract({ address: BONZO.dataProvider, abi: dataAbi, functionName: "getReserveTokensAddresses", args: [asset] }),
    c.readContract({ address: BONZO.dataProvider, abi: dataAbi, functionName: "getReserveData", args: [asset] }),
    c.readContract({ address: BONZO.dataProvider, abi: dataAbi, functionName: "getReserveConfigurationData", args: [asset] }),
    c.readContract({ address: BONZO.lendingPool, abi: poolAbi, functionName: "paused" }),
    c
      .readContract({ address: BONZO.oracle, abi: oracleAbi, functionName: "getAssetPrice", args: [asset] })
      .then((p) => ({ ok: true as const, priceUsd: Number(formatUnits(p, 8)) }))
      .catch((err: any) => ({ ok: false as const, error: String(err?.shortMessage ?? err?.message ?? err).split("\n")[0].slice(0, 160) })),
  ]);
  const [availableLiquidity, stableDebt, variableDebt, liquidityRate] = data;
  const totalDebt = stableDebt + variableDebt;
  const supplied = availableLiquidity + totalDebt;
  return {
    asset,
    aToken: tokens[0],
    availableLiquidity,
    totalDebt,
    utilizationPct: supplied === 0n ? 0 : Number((totalDebt * 10_000n) / supplied) / 100,
    // Aave quotes an APR in ray; compounded per second it is effectively the APY at these sizes.
    supplyApyPct: Number((liquidityRate * 1_000_000n) / RAY) / 10_000,
    active: conf[8],
    frozen: conf[9],
    paused,
    oracle,
  };
}

/** The CFO's supplied WHBAR on Bonzo (its aToken balance), in tinybars. */
export async function bonzoPosition(user: Address = cfoAccount().address, asset: Address = WHBAR.token): Promise<bigint> {
  const d = await publicClient().readContract({ address: BONZO.dataProvider, abi: dataAbi, functionName: "getUserReserveData", args: [asset, user] });
  return d[0];
}

export interface TxStep {
  step: string;
  hash: Hex;
  url: string;
}

/**
 * Simulates a Bonzo deposit from the CFO without sending it. On testnet the pool refuses outside depositors
 * (CALLER_NOT_AUTHORIZED inside its aToken), so the CFO checks this before it trusts the venue with money.
 */
export async function bonzoPreflight(tinybars = 1n): Promise<{ ok: true } | { ok: false; reason: string }> {
  const me = cfoAccount().address;
  const data = encodeFunctionData({ abi: poolAbi, functionName: "deposit", args: [WHBAR.token, tinybars, me, 0] });
  const allowance = await publicClient().readContract({ address: WHBAR.token, abi: erc20Abi, functionName: "allowance", args: [me, BONZO.lendingPool] });
  const balance = await publicClient().readContract({ address: WHBAR.token, abi: erc20Abi, functionName: "balanceOf", args: [me] });
  if (allowance < tinybars || balance < tinybars) {
    // Without WHBAR and an approval the simulation only proves the transfer would fail, which says nothing about Bonzo.
    return { ok: false, reason: "cannot simulate: the CFO holds no approved WHBAR" };
  }
  try {
    await publicClient().call({ account: me, to: BONZO.lendingPool, data });
    return { ok: true };
  } catch (err: any) {
    return { ok: false, reason: revertReason(err) };
  }
}

export const revertReason = (err: any): string => {
  const msg = String(err?.details ?? err?.shortMessage ?? err?.message ?? err);
  const m = msg.match(/execution reverted:?\s*([^\n"]+)/i);
  return (m ? m[1] : msg.split("\n")[0]).trim().slice(0, 160);
};

/**
 * Sends one contract call from the CFO and waits for it. The call is simulated first (gas estimate): a call that
 * would revert is never sent, so a refused move costs nothing. Hedera charges at least 80% of the gas limit, so the
 * limit is the estimate plus 20%, never a large fixed number.
 */
export async function send(step: string, to: Address, data: Hex, value = 0n, signer: Signer = cfoSigner()): Promise<TxStep> {
  const { wallet, account } = signer;
  const c = publicClient();
  let gas: bigint;
  try {
    gas = ((await c.estimateGas({ account, to, data, value })) * 12n) / 10n;
  } catch (err) {
    throw new PreflightError(step, revertReason(err));
  }
  const hash = await wallet.sendTransaction({ account, chain: wallet.chain, to, data, value, gas });
  let receipt;
  try {
    receipt = await c.waitForTransactionReceipt({ hash, timeout: 90_000 });
  } catch {
    // It reached the network but its outcome was not read: keep the hash so nobody loses track of it.
    throw new TxRevertedError(step, hash, "unconfirmed");
  }
  if (receipt.status !== "success") throw new TxRevertedError(step, hash);
  return { step, hash, url: hashscanTx(hash) };
}

/** The simulation said the call would revert; nothing was sent. */
export class PreflightError extends Error {
  constructor(
    readonly step: string,
    readonly reason: string,
  ) {
    super(`${step} would revert: ${reason} (not sent)`);
  }
}

/** A transaction that was sent and reverted, or whose outcome could not be read ("unconfirmed"). */
export class TxRevertedError extends Error {
  constructor(
    readonly step: string,
    readonly hash: Hex,
    readonly outcome: "reverted" | "unconfirmed" = "reverted",
  ) {
    super(`${step} ${outcome === "reverted" ? "reverted" : "was sent but not confirmed"} (${hashscanTx(hash)})`);
  }

  get txStep(): TxStep {
    return { step: `${this.step} (${this.outcome})`, hash: this.hash, url: hashscanTx(this.hash) };
  }
}

/** Approves `spender` once for a large amount, so later moves skip the (expensive) approve call. */
export async function ensureAllowance(token: Address, spender: Address, amount: bigint, steps: TxStep[], label: string, signer: Signer = cfoSigner()) {
  const owner = signer.account.address;
  const current = await publicClient().readContract({ address: token, abi: erc20Abi, functionName: "allowance", args: [owner, spender] });
  if (current >= amount) return;
  const big = amount > 10n ** 15n ? amount : 10n ** 15n;
  steps.push(await send(label, token, encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [spender, big] }), 0n, signer));
}

export async function tokenBalance(token: Address, owner: Address = cfoAccount().address): Promise<bigint> {
  return publicClient().readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [owner] });
}

/** Wraps `tinybars` of the CFO's HBAR into WHBAR and supplies it to Bonzo. Returns every transaction it sent. */
export async function supplyHbar(tinybars: bigint): Promise<TxStep[]> {
  if (tinybars <= 0n) throw new Error("nothing to supply");
  const me = cfoAccount().address;
  const steps: TxStep[] = [];
  steps.push(await send("wrap HBAR", WHBAR.contract, encodeFunctionData({ abi: whbarAbi, functionName: "deposit" }), tinybarsToWei(tinybars)));
  await ensureAllowance(WHBAR.token, BONZO.lendingPool, tinybars, steps, "approve Bonzo");
  steps.push(
    await send("supply to Bonzo", BONZO.lendingPool, encodeFunctionData({ abi: poolAbi, functionName: "deposit", args: [WHBAR.token, tinybars, me, 0] })),
  );
  return steps;
}

/** Withdraws `tinybars` of WHBAR from Bonzo (all of it when "all") and unwraps it back to HBAR. */
export async function withdrawHbar(tinybars: bigint | "all"): Promise<{ steps: TxStep[]; amount: bigint }> {
  const me = cfoAccount().address;
  const position = await bonzoPosition(me);
  const amount = tinybars === "all" ? position : tinybars < position ? tinybars : position;
  if (amount <= 0n) throw new Error("nothing supplied on Bonzo");
  const before = await publicClient().readContract({ address: WHBAR.token, abi: erc20Abi, functionName: "balanceOf", args: [me] });
  const steps: TxStep[] = [];
  // Aave's "everything" sentinel, so interest earned between the read and the call comes out too.
  const arg = tinybars === "all" ? 2n ** 256n - 1n : amount;
  steps.push(await send("withdraw from Bonzo", BONZO.lendingPool, encodeFunctionData({ abi: poolAbi, functionName: "withdraw", args: [WHBAR.token, arg, me] })));
  const after = await publicClient().readContract({ address: WHBAR.token, abi: erc20Abi, functionName: "balanceOf", args: [me] });
  const received = after - before > 0n ? after - before : amount;
  await ensureAllowance(WHBAR.token, WHBAR.contract, received, steps, "approve unwrap");
  steps.push(await send("unwrap WHBAR", WHBAR.contract, encodeFunctionData({ abi: whbarAbi, functionName: "withdraw", args: [received] })));
  return { steps, amount: received };
}
