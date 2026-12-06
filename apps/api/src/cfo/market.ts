import { config } from "../config.js";
import { bonzoPreflight, readBonzoReserve } from "./bonzo.js";
import { cfoAccount, publicClient, WEI_PER_TINYBAR } from "./evm.js";
import type { MarketSnapshot } from "./model.js";
import { dcaSauce, movableSauce } from "./store.js";
import { quoteHbarToSauce, quoteHbarToSauceV1, quoteSauceToHbar, quoteSauceToHbarV1, SAUCE_DECIMALS, sauceBalance, saucerStats, xsauceBalance, xsauceToSauce } from "./saucerswap.js";

/**
 * Live inputs for the CFO: prices from independent sources, the xSAUCE vault, Bonzo's state, and the CFO's own
 * positions. Every read is allowed to fail on its own: a missing number makes a venue "degraded", it never throws.
 */

/** The Hedera network's own HBAR/USD exchange rate (set by the council, used to price fees), from the mirror node. */
export async function networkHbarUsd(fetchFn: typeof fetch = fetch): Promise<number | null> {
  try {
    const res = await fetchFn(`${config.hedera.mirrorUrl}/network/exchangerate`, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return null;
    const r = ((await res.json()) as any)?.current_rate;
    return r?.hbar_equivalent ? r.cent_equivalent / r.hbar_equivalent / 100 : null;
  } catch {
    return null;
  }
}

const midHbarPerSauce = (sauceForOneHbar: bigint | null) =>
  sauceForOneHbar && sauceForOneHbar > 0n ? 1 / (Number(sauceForOneHbar) / 10 ** SAUCE_DECIMALS / 0.997) : null;

const orNull = <T>(p: Promise<T>): Promise<T | null> => p.catch(() => null);

/**
 * `preflight` simulates a Bonzo deposit from the CFO's own account; the defi-pulse seller leaves it out (it sells
 * public market data, and whether Bonzo takes the CFO's money is the CFO's own question).
 */
export async function readMarket(opts: { preflight?: boolean } = {}): Promise<MarketSnapshot> {
  const withPreflight = opts.preflight ?? true;
  const ONE_HBAR = 100_000_000n;
  const ONE_XSAUCE = 10n ** BigInt(SAUCE_DECIMALS);
  const [network, stats, sauceOut, sauceOutV1, ratio, reserve, preflight] = await Promise.all([
    networkHbarUsd(),
    saucerStats(),
    orNull(quoteHbarToSauce(ONE_HBAR)),
    orNull(quoteHbarToSauceV1(ONE_HBAR)),
    orNull(xsauceToSauce(ONE_XSAUCE)),
    orNull(readBonzoReserve()),
    withPreflight ? orNull(bonzoPreflight()) : Promise.resolve(null),
  ]);
  return {
    ts: new Date().toISOString(),
    hbarUsd: { network, saucer: stats.hbarUsd },
    // Both quotes include a 0.30% pool fee; adding it back gives mid prices that compare like for like.
    hbarPerSauce: { v2: midHbarPerSauce(sauceOut), v1: midHbarPerSauce(sauceOutV1) },
    xsauceRatio: ratio !== null ? Number(ratio) / Number(ONE_XSAUCE) : null,
    stakingApyPct: stats.stakingApyPct,
    bonzo: reserve
      ? {
          paused: reserve.paused,
          active: reserve.active,
          frozen: reserve.frozen,
          oracleOk: reserve.oracle.ok,
          preflightOk: preflight?.ok ?? false,
          preflightReason: !withPreflight ? "not checked" : preflight && !preflight.ok ? preflight.reason : preflight ? null : "simulation failed",
          liquidity: reserve.availableLiquidity,
        }
      : null,
    drill: null,
  };
}

/** Just the two on-chain prices of one token, in HBAR per token: what a DCA buy needs. */
export async function readTokenPrices(token: `0x${string}`, decimals: number): Promise<MarketSnapshot["hbarPerSauce"]> {
  const ONE_HBAR = 100_000_000n;
  const [v2, v1] = await Promise.all([orNull(quoteHbarToSauce(ONE_HBAR, token)), orNull(quoteHbarToSauceV1(ONE_HBAR, token))]);
  const mid = (out: bigint | null) => (out && out > 0n ? 1 / (Number(out) / 10 ** decimals / 0.997) : null);
  return { v2: mid(v2), v1: mid(v1) };
}

export interface Positions {
  cfoHbar: bigint;
  /** Loose SAUCE that is not a DCA holding. */
  sauce: bigint;
  /** SAUCE held from DCA buys. */
  dcaSauce: bigint;
  xsauce: bigint;
  /** SAUCE the xSAUCE is worth, plus loose SAUCE. */
  sauceValue: bigint;
  /** What selling all of it would bring back, in tinybars (quoted on-chain). */
  stakedHbar: bigint;
  /** Where stakedHbar came from. "unknown": no pool answered, so it is a 1-tinybar placeholder that only says "something is staked". */
  valuedBy: "v2" | "v1" | "unknown" | "none";
}

export async function readPositions(): Promise<Positions> {
  const me = cfoAccount().address;
  const [wei, sauce, xsauce] = await Promise.all([publicClient().getBalance({ address: me }), sauceBalance(me), xsauceBalance(me)]);
  // SAUCE bought by DCA is a holding, not a staked position: the breaker and "unstake" leave it alone.
  const bought = dcaSauce();
  const held = bought < sauce ? bought : sauce;
  // For a user's CFO, SAUCE its own moves did not produce is the user's DCA savings: neither held nor a position here.
  const loose = movableSauce(sauce);
  const inSauce = (await xsauceToSauce(xsauce)) + loose;
  const cfoHbar = wei / WEI_PER_TINYBAR;
  if (inSauce === 0n) return { cfoHbar, sauce: loose, dcaSauce: held, xsauce, sauceValue: 0n, stakedHbar: 0n, valuedBy: "none" };
  // A position must never read as zero because a quote failed: the circuit breaker would think nothing is at risk.
  const v2 = await orNull(quoteSauceToHbar(inSauce));
  if (v2 !== null && v2 > 0n) return { cfoHbar, sauce: loose, dcaSauce: held, xsauce, sauceValue: inSauce, stakedHbar: v2, valuedBy: "v2" };
  const v1 = await orNull(quoteSauceToHbarV1(inSauce));
  if (v1 !== null && v1 > 0n) return { cfoHbar, sauce: loose, dcaSauce: held, xsauce, sauceValue: inSauce, stakedHbar: v1, valuedBy: "v1" };
  return { cfoHbar, sauce: loose, dcaSauce: held, xsauce, sauceValue: inSauce, stakedHbar: 1n, valuedBy: "unknown" };
}
