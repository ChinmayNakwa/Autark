import { concat, encodeFunctionData, numberToHex, parseAbi, type Address, type Hex } from "viem";
import { ensureAllowance, send, tokenBalance, type TxStep } from "./bonzo.js";
import { cfoSigner, publicClient, type Signer, tinybarsToWei } from "./evm.js";

/**
 * SaucerSwap on Hedera testnet: V2 swaps between HBAR and SAUCE, and single-sided staking of SAUCE into xSAUCE
 * through the Mothership. xSAUCE is the CFO's yield venue: it earns a share of SaucerSwap's fees, and its SAUCE
 * value per xSAUCE only ever goes up, which is what the circuit breaker watches.
 *
 * Contract ids from https://docs.saucerswap.finance (testnet): V2 SwapRouter 0.0.1414040, QuoterV2 0.0.1390002,
 * Mothership 0.0.1418650, SAUCE 0.0.1183558, xSAUCE 0.0.1418651, WHBAR 0.0.15058.
 */
export const SAUCER = {
  router: "0x0000000000000000000000000000000000159398" as Address,
  /** V1 (Uniswap v2 style) router 0.0.19264: a second, independent HBAR/SAUCE pool for the circuit breaker. */
  routerV1: "0x0000000000000000000000000000000000004b40" as Address,
  quoter: "0x00000000000000000000000000000000001535b2" as Address,
  mothership: "0x000000000000000000000000000000000015a59a" as Address,
  sauce: "0x0000000000000000000000000000000000120f46" as Address,
  xsauce: "0x000000000000000000000000000000000015a59b" as Address,
  whbar: "0x0000000000000000000000000000000000003aD2" as Address,
  /** The HBAR/SAUCE V2 pool's fee tier (0.30%), the deepest testnet pool for the pair. */
  fee: 3000,
  api: "https://test-api.saucerswap.finance",
};
export const SAUCE_DECIMALS = 6;

const routerAbi = parseAbi([
  "struct ExactInputParams { bytes path; address recipient; uint256 deadline; uint256 amountIn; uint256 amountOutMinimum; }",
  "function exactInput(ExactInputParams params) payable returns (uint256 amountOut)",
  "function multicall(bytes[] data) payable returns (bytes[] results)",
  "function refundETH() payable",
  "function unwrapWHBAR(uint256 amountMinimum, address recipient) payable",
]);
const quoterAbi = parseAbi([
  "function quoteExactInput(bytes path, uint256 amountIn) returns (uint256 amountOut, uint160[] sqrtPriceX96AfterList, uint32[] initializedTicksCrossedList, uint256 gasEstimate)",
]);
const routerV1Abi = parseAbi(["function getAmountsOut(uint256 amountIn, address[] path) view returns (uint256[] amounts)"]);
const mothershipAbi = parseAbi([
  "function enter(uint256 amount)",
  "function leave(uint256 share)",
  "function xSauceForSauce(uint256 xSauceAmount) view returns (uint256)",
]);

/** A V2 path: token, 3-byte fee, token. */
export const path = (from: Address, to: Address, fee = SAUCER.fee): Hex => concat([from, numberToHex(fee, { size: 3 }), to]);

/** SAUCE out for `tinybars` of HBAR in, from the on-chain quoter (no transaction). */
export async function quoteHbarToSauce(tinybars: bigint, token: Address = SAUCER.sauce): Promise<bigint> {
  const { result } = await publicClient().simulateContract({
    address: SAUCER.quoter,
    abi: quoterAbi,
    functionName: "quoteExactInput",
    args: [path(SAUCER.whbar, token), tinybars],
  });
  return result[0];
}

/** SAUCE out for `tinybars` of HBAR in at the V1 pool (a read, no transaction). */
export async function quoteHbarToSauceV1(tinybars: bigint, token: Address = SAUCER.sauce): Promise<bigint> {
  const amounts = await publicClient().readContract({
    address: SAUCER.routerV1,
    abi: routerV1Abi,
    functionName: "getAmountsOut",
    args: [tinybars, [SAUCER.whbar, token]],
  });
  return amounts[amounts.length - 1];
}

/** Tinybars out for `sauce` in at the V1 pool (a read): the fallback when the V2 quoter does not answer. */
export async function quoteSauceToHbarV1(sauce: bigint): Promise<bigint> {
  const amounts = await publicClient().readContract({
    address: SAUCER.routerV1,
    abi: routerV1Abi,
    functionName: "getAmountsOut",
    args: [sauce, [SAUCER.sauce, SAUCER.whbar]],
  });
  return amounts[amounts.length - 1];
}

/** Tinybars out for `sauce` (6 decimals) in. */
export async function quoteSauceToHbar(sauce: bigint, token: Address = SAUCER.sauce): Promise<bigint> {
  const { result } = await publicClient().simulateContract({
    address: SAUCER.quoter,
    abi: quoterAbi,
    functionName: "quoteExactInput",
    args: [path(token, SAUCER.whbar), sauce],
  });
  return result[0];
}

/** SAUCE that `xsauce` is worth at the Mothership right now (both 6 decimals). */
export async function xsauceToSauce(xsauce: bigint): Promise<bigint> {
  if (xsauce === 0n) return 0n;
  return publicClient().readContract({ address: SAUCER.mothership, abi: mothershipAbi, functionName: "xSauceForSauce", args: [xsauce] });
}

const deadline = () => BigInt(Math.floor(Date.now() / 1000) + 600);

/** Swaps `tinybars` of HBAR for SAUCE (at least `minOut`). */
export async function swapHbarForSauce(tinybars: bigint, minOut: bigint, signer: Signer = cfoSigner(), token: Address = SAUCER.sauce, symbol = "SAUCE"): Promise<TxStep> {
  const me = signer.account.address;
  const swap = encodeFunctionData({
    abi: routerAbi,
    functionName: "exactInput",
    args: [{ path: path(SAUCER.whbar, token), recipient: me, deadline: deadline(), amountIn: tinybars, amountOutMinimum: minOut }],
  });
  const refund = encodeFunctionData({ abi: routerAbi, functionName: "refundETH" });
  const data = encodeFunctionData({ abi: routerAbi, functionName: "multicall", args: [[swap, refund]] });
  return send(`swap HBAR→${symbol}`, SAUCER.router, data, tinybarsToWei(tinybars), signer);
}

/** Swaps `sauce` for HBAR (at least `minOut` tinybars), unwrapped straight to the CFO's account. */
export async function swapSauceForHbar(sauce: bigint, minOut: bigint, signer: Signer = cfoSigner(), token: Address = SAUCER.sauce, symbol = "SAUCE"): Promise<TxStep[]> {
  const me = signer.account.address;
  const steps: TxStep[] = [];
  await ensureAllowance(token, SAUCER.router, sauce, steps, `approve router (${symbol})`, signer);
  // The router receives the WHBAR and unwraps it to us in the same call (SaucerSwap's documented pattern).
  const swap = encodeFunctionData({
    abi: routerAbi,
    functionName: "exactInput",
    args: [{ path: path(token, SAUCER.whbar), recipient: SAUCER.router, deadline: deadline(), amountIn: sauce, amountOutMinimum: minOut }],
  });
  const unwrap = encodeFunctionData({ abi: routerAbi, functionName: "unwrapWHBAR", args: [minOut, me] });
  steps.push(await send(`swap ${symbol}→HBAR`, SAUCER.router, encodeFunctionData({ abi: routerAbi, functionName: "multicall", args: [[swap, unwrap]] }), 0n, signer));
  return steps;
}

/** Stakes `sauce` into xSAUCE at the Mothership. */
export async function stakeSauce(sauce: bigint): Promise<TxStep[]> {
  const steps: TxStep[] = [];
  await ensureAllowance(SAUCER.sauce, SAUCER.mothership, sauce, steps, "approve Mothership (SAUCE)");
  steps.push(await send("stake SAUCE→xSAUCE", SAUCER.mothership, encodeFunctionData({ abi: mothershipAbi, functionName: "enter", args: [sauce] })));
  return steps;
}

/** Unstakes `xsauce` back into SAUCE. */
export async function unstakeXsauce(xsauce: bigint): Promise<TxStep[]> {
  const steps: TxStep[] = [];
  await ensureAllowance(SAUCER.xsauce, SAUCER.mothership, xsauce, steps, "approve Mothership (xSAUCE)");
  steps.push(await send("unstake xSAUCE→SAUCE", SAUCER.mothership, encodeFunctionData({ abi: mothershipAbi, functionName: "leave", args: [xsauce] })));
  return steps;
}

export const sauceBalance = (owner?: Address) => tokenBalance(SAUCER.sauce, owner);
export const xsauceBalance = (owner?: Address) => tokenBalance(SAUCER.xsauce, owner);

/** SaucerSwap's own published numbers: HBAR's and SAUCE's USD prices and the staking APY. */
export async function saucerStats(
  fetchFn: typeof fetch = fetch,
): Promise<{ hbarUsd: number | null; sauceUsd: number | null; stakingApyPct: number | null }> {
  const get = (p: string) =>
    fetchFn(`${SAUCER.api}${p}`, { signal: AbortSignal.timeout(10_000) })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
  const [tokens, sss] = await Promise.all([get("/tokens"), get("/stats/sss")]);
  const price = (id: string) => {
    const t = Array.isArray(tokens) ? tokens.find((x: any) => x.id === id) : null;
    return typeof t?.priceUsd === "number" && t.priceUsd > 0 ? t.priceUsd : null;
  };
  return {
    hbarUsd: price("0.0.15058"),
    sauceUsd: price("0.0.1183558"),
    // avg5day is a fraction (0.0168 = 1.68%).
    stakingApyPct: typeof sss?.avg5day === "number" ? sss.avg5day * 100 : null,
  };
}
