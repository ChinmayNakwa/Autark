import { readMarket } from "./market.js";
import type { MarketSnapshot } from "./model.js";

/**
 * defi-pulse: an x402 seller of Hedera DeFi market data. It is what the CFO buys its prices from (paying its own way
 * for its inputs), and any other team's agent can buy it too. The numbers come from independent sources: the
 * network's HBAR/USD rate (mirror node), SaucerSwap's API, the SaucerSwap V1 and V2 pools on-chain, the xSAUCE vault,
 * and Bonzo Lend's pool.
 */

const num = { type: ["number", "null"] };
export const pulseInput = { type: "object", properties: {}, additionalProperties: false };
export const pulseOutput = {
  type: "object",
  required: ["ts", "hbarUsd", "hbarPerSauce", "xsauceRatio", "stakingApyPct", "bonzo", "sources"],
  properties: {
    ts: { type: "string" },
    hbarUsd: { type: "object", required: ["network", "saucer"], properties: { network: num, saucer: num } },
    hbarPerSauce: { type: "object", required: ["v2", "v1"], properties: { v2: num, v1: num } },
    xsauceRatio: num,
    stakingApyPct: num,
    bonzo: {
      type: ["object", "null"],
      properties: {
        paused: { type: "boolean" },
        active: { type: "boolean" },
        frozen: { type: "boolean" },
        oracleOk: { type: "boolean" },
        liquidityTinybars: { type: "string", pattern: "^[0-9]+$" },
      },
    },
    sources: { type: "array", items: { type: "string" } },
  },
};

export async function defiPulse() {
  const m = await readMarket({ preflight: false });
  return {
    ts: m.ts,
    hbarUsd: m.hbarUsd,
    hbarPerSauce: m.hbarPerSauce,
    xsauceRatio: m.xsauceRatio,
    stakingApyPct: m.stakingApyPct,
    bonzo: m.bonzo
      ? { paused: m.bonzo.paused, active: m.bonzo.active, frozen: m.bonzo.frozen, oracleOk: m.bonzo.oracleOk, liquidityTinybars: m.bonzo.liquidity.toString() }
      : null,
    sources: [
      "hedera mirror node /network/exchangerate",
      "SaucerSwap API (test-api.saucerswap.finance)",
      "SaucerSwap V2 QuoterV2 0.0.1390002 and V1 router 0.0.19264",
      "SaucerSwap Mothership 0.0.1418650",
      "Bonzo Lend LendingPool and data provider",
    ],
  };
}

/** Turns a bought pulse back into the CFO's snapshot (Bonzo's deposit check is added by the CFO itself). */
export function snapshotFromPulse(p: Awaited<ReturnType<typeof defiPulse>>): MarketSnapshot {
  return {
    ts: p.ts,
    hbarUsd: p.hbarUsd,
    hbarPerSauce: p.hbarPerSauce,
    xsauceRatio: p.xsauceRatio,
    stakingApyPct: p.stakingApyPct,
    bonzo: p.bonzo
      ? { ...p.bonzo, liquidity: BigInt(p.bonzo.liquidityTinybars), preflightOk: false, preflightReason: "not checked" }
      : null,
    drill: null,
  };
}
