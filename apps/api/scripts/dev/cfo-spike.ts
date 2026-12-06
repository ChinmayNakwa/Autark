/**
 * Live check of the CFO's venues on Hedera testnet. Prints addresses and HashScan links, never keys.
 *   1. Bonzo: simulates a deposit (nothing sent) and reports whether the pool would accept it.
 *   2. SaucerSwap: swaps HBAR→SAUCE, stakes it into xSAUCE, unstakes, swaps back to HBAR.
 * Costs network fees, about 1–2 testnet HBAR per contract call (7–9 calls on a first run, fewer once approvals exist),
 * plus the round trip's swap fees and slippage.
 *
 *   npx tsx scripts/dev/cfo-spike.ts [hbar=2]
 */
import { formatUnits } from "viem";
import { bonzoPreflight, readBonzoReserve } from "../../src/cfo/bonzo.js";
import { cfoAccount, publicClient } from "../../src/cfo/evm.js";
import { defaultCtx, enterCtx } from "../../src/cfo/ctx.js";
import {
  quoteHbarToSauce,
  quoteSauceToHbar,
  sauceBalance,
  saucerStats,
  stakeSauce,
  swapHbarForSauce,
  swapSauceForHbar,
  unstakeXsauce,
  xsauceBalance,
  xsauceToSauce,
} from "../../src/cfo/saucerswap.js";

const hbar = Number(process.argv[2] ?? "2");
const tinybars = BigInt(Math.round(hbar * 1e8));
// This script moves Autark's own CFO money: say so explicitly.
enterCtx(defaultCtx());
const me = cfoAccount().address;
const bal = async () => Number(formatUnits(await publicClient().getBalance({ address: me }), 18)).toFixed(4);
const show = (steps: { step: string; url: string }[]) => steps.forEach((s) => console.log("  ", s.step, s.url));

console.log("CFO", me, "balance", await bal(), "HBAR");
const reserve = await readBonzoReserve();
console.log("bonzo", { paused: reserve.paused, active: reserve.active, liquidity: reserve.availableLiquidity, oracle: reserve.oracle });
console.log("bonzo preflight", await bonzoPreflight());
console.log("saucer stats", await saucerStats());

const quote = await quoteHbarToSauce(tinybars);
console.log(`quote ${hbar} HBAR -> ${formatUnits(quote, 6)} SAUCE`);
show([await swapHbarForSauce(tinybars, (quote * 97n) / 100n)]);
const sauce = await sauceBalance();
console.log("SAUCE", formatUnits(sauce, 6), "balance", await bal());

show(await stakeSauce(sauce));
const xs = await xsauceBalance();
console.log("xSAUCE", formatUnits(xs, 6), "worth", formatUnits(await xsauceToSauce(xs), 6), "SAUCE; balance", await bal());

show(await unstakeXsauce(xs));
const back = await sauceBalance();
const q2 = await quoteSauceToHbar(back);
console.log("SAUCE back", formatUnits(back, 6), "quote", formatUnits(q2, 8), "HBAR");
show(await swapSauceForHbar(back, (q2 * 97n) / 100n));
console.log("done; balance", await bal(), "SAUCE", formatUnits(await sauceBalance(), 6), "xSAUCE", formatUnits(await xsauceBalance(), 6));
