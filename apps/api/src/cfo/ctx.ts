import { AsyncLocalStorage } from "node:async_hooks";
import { Mutex } from "async-mutex";
import { agentAccountId, agentSigningKey, ensureAgentWallet } from "../agents/wallet.js";
import { config, fleetName } from "../config.js";
import { db } from "../db.js";

/**
 * Which CFO an operation belongs to. The default is Autark's own (CFO_ACCOUNT_ID / CFO_PRIVATE_KEY, firm ""); a signed-in
 * user's is built from their agent wallet and their own limits. The engine, the venues and the store read the current
 * context instead of `config.cfo`, so one engine serves every firm without its code knowing which.
 */

export interface CfoLimits {
  maxMoveHbar: number;
  approveAboveHbar: number;
  gasReserveHbar: number;
}

export interface CfoCtx {
  /** "" for Autark's own CFO, else the signed-in user's lower-case address. */
  firm: string;
  /** The name on the audit trail: cfo.autark.eth, or cfo.<handle>. */
  agent: string;
  accountId: string;
  privateKey: `0x${string}`;
  limits: CfoLimits;
  auto: boolean;
  /** Only Autark's CFO buys market data over x402 and funds the fleet's desk. */
  isDefault: boolean;
}

/** The most a user may set: their CFO moves real (testnet) HBAR from a wallet the platform signs for. */
export const LIMIT_CEILING: CfoLimits = { maxMoveHbar: 10, approveAboveHbar: 10, gasReserveHbar: 20 };
export const LIMIT_DEFAULTS: CfoLimits = { maxMoveHbar: 5, approveAboveHbar: 2, gasReserveHbar: 3 };

db.exec(`
CREATE TABLE IF NOT EXISTS cfo_firms (
  user_address TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 1,
  auto INTEGER NOT NULL DEFAULT 0,
  max_move_hbar REAL NOT NULL,
  approve_above_hbar REAL NOT NULL,
  gas_reserve_hbar REAL NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS firm_profiles (
  user_address TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  is_public INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
`);

export const defaultCtx = (): CfoCtx => ({
  firm: "",
  agent: fleetName("cfo"),
  accountId: config.cfo.accountId,
  privateKey: (config.cfo.privateKey.startsWith("0x") ? config.cfo.privateKey : `0x${config.cfo.privateKey}`) as `0x${string}`,
  limits: { maxMoveHbar: config.cfo.maxMoveHbar, approveAboveHbar: config.cfo.approveAboveHbar, gasReserveHbar: config.cfo.gasReserveHbar },
  auto: config.cfo.auto,
  isDefault: true,
});

const storage = new AsyncLocalStorage<CfoCtx>();
/** For reading (names, limits, state keys): outside any context this is Autark's own CFO. */
export const currentCtx = (): CfoCtx => storage.getStore() ?? defaultCtx();
export const withCtx = <T>(ctx: CfoCtx, fn: () => T): T => storage.run(ctx, fn);
/** Puts the rest of this async flow in `ctx` (a one-off script); request handlers use withCtx. */
export const enterCtx = (ctx: CfoCtx) => storage.enterWith(ctx);

/**
 * For signing: the context must have been set on purpose. A code path that forgot withCtx would otherwise fall back to
 * Autark's CFO and move Autark's money while serving a user; this makes it fail instead.
 */
export function signingCtx(): CfoCtx {
  const ctx = storage.getStore();
  if (!ctx) throw new Error("no CFO context set: wrap the call in withCtx(userCtx(user)) or withCtx(defaultCtx())");
  return ctx;
}

/** One lock per firm: ticks, proposals and approvals of one CFO never overlap, and different firms do not wait on each other. */
const locks = new Map<string, Mutex>();
export const lockFor = (firm: string): Mutex => locks.get(firm) ?? (locks.set(firm, new Mutex()), locks.get(firm)!);

interface FirmRow {
  enabled: number;
  auto: number;
  max_move_hbar: number;
  approve_above_hbar: number;
  gas_reserve_hbar: number;
}
const rowOf = (user: string) => db.prepare("SELECT * FROM cfo_firms WHERE user_address = ?").get(user.toLowerCase()) as FirmRow | undefined;

export const isCfoEnabled = (user: string) => Boolean(rowOf(user)?.enabled);

export function userLimits(user: string): CfoLimits {
  const r = rowOf(user);
  return r ? { maxMoveHbar: r.max_move_hbar, approveAboveHbar: r.approve_above_hbar, gasReserveHbar: r.gas_reserve_hbar } : { ...LIMIT_DEFAULTS };
}

export class CfoLimitError extends Error {}

/** Checks a user's limits against the ceiling. */
export function checkLimits(l: Partial<CfoLimits>): CfoLimits {
  const out = { ...LIMIT_DEFAULTS, ...l };
  for (const k of Object.keys(LIMIT_CEILING) as (keyof CfoLimits)[]) {
    const v = out[k];
    if (!Number.isFinite(v) || v <= 0 || v > LIMIT_CEILING[k]) throw new CfoLimitError(`${k} must be above 0 and at most ${LIMIT_CEILING[k]}`);
  }
  if (out.approveAboveHbar > out.maxMoveHbar) throw new CfoLimitError("approveAboveHbar cannot be above maxMoveHbar");
  return out;
}

/** Switches a user's CFO on (or updates its limits). It runs on their agent wallet, which must already have an account. */
export function saveCfoFirm(user: string, limits: Partial<CfoLimits>, auto?: boolean) {
  const l = checkLimits({ ...userLimits(user), ...limits });
  const prev = rowOf(user);
  db.prepare(
    `INSERT INTO cfo_firms (user_address, enabled, auto, max_move_hbar, approve_above_hbar, gas_reserve_hbar, created_at)
     VALUES (@u, 1, @auto, @a, @b, @c, @now)
     ON CONFLICT(user_address) DO UPDATE SET enabled = 1, auto = @auto, max_move_hbar = @a, approve_above_hbar = @b, gas_reserve_hbar = @c`,
  ).run({ u: user.toLowerCase(), auto: (auto ?? Boolean(prev?.auto)) ? 1 : 0, a: l.maxMoveHbar, b: l.approveAboveHbar, c: l.gasReserveHbar, now: new Date().toISOString() });
}

export function disableCfoFirm(user: string) {
  db.prepare("UPDATE cfo_firms SET enabled = 0, auto = 0 WHERE user_address = ?").run(user.toLowerCase());
}

export class CfoCtxError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 409 | 503 = 400,
  ) {
    super(message);
  }
}

/** The signed-in user's CFO: their agent wallet's account and key, their limits. Throws until the wallet has an account. */
export function userCtx(user: string): CfoCtx {
  const firm = user.toLowerCase();
  const r = rowOf(firm);
  if (!r?.enabled) throw new CfoCtxError("your CFO is not switched on yet");
  ensureAgentWallet(firm);
  const accountId = agentAccountId(firm);
  if (!accountId) throw new CfoCtxError("your agent wallet has no Hedera account yet; create it first", 409);
  const handle = (db.prepare("SELECT slug FROM firm_profiles WHERE user_address = ?").get(firm) as { slug: string } | undefined)?.slug;
  return {
    firm,
    agent: handle ? `cfo.${handle}.autark.eth` : `cfo.${firm.slice(0, 8)}`,
    accountId,
    privateKey: agentSigningKey(firm),
    limits: userLimits(firm),
    auto: Boolean(r.auto),
    isDefault: false,
  };
}

/** Every firm whose CFO decides on a timer. */
export const autoFirms = (): string[] =>
  (db.prepare("SELECT user_address FROM cfo_firms WHERE enabled = 1 AND auto = 1 ORDER BY user_address").all() as { user_address: string }[]).map((r) => r.user_address);
