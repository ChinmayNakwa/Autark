/**
 * The tokens users' DCA may buy on SaucerSwap testnet: those that trade against HBAR on both its V1 and V2 pools with
 * prices close enough to cross-check (checked 2026-12-06; USDC and CLXY failed). Every buy re-checks the two pools.
 */
export const TOKENS = {
  SAUCE: { symbol: "SAUCE", id: "0.0.1183558", decimals: 6, historyKey: "sauce_history" },
  HLQT: { symbol: "HLQT", id: "0.0.4360535", decimals: 8, historyKey: "price_history:HLQT" },
} as const;

export type TokenSymbol = keyof typeof TOKENS;
export type Token = (typeof TOKENS)[TokenSymbol];
export const isTokenSymbol = (v: unknown): v is TokenSymbol => typeof v === "string" && Object.hasOwn(TOKENS, v);
