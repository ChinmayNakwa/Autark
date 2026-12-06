import { PrivateKey } from "@hiero-ledger/sdk";
import { Mutex } from "async-mutex";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { ASSET, ASSET_SYMBOL, config, fromUnits } from "../config.js";
import { decryptSecret, encryptSecret, secretsConfigured } from "../crypto/secrets.js";
import { db } from "../db.js";
import { createAccountFor, operatorConfigured, transferFrom, type TransferOutcome } from "../hedera/operator.js";
import { SafePayer } from "../x402/safePayer.js";
import { lookupAuthorization } from "../x402/chain.js";
import { capForUser } from "../x402/userCap.js";
import { QuotaError, returnQuota, takeQuota } from "../platform/quota.js";

/** Something the signed-in user can act on (status is the HTTP code to answer with). */
export class AgentWalletError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 409 | 502 | 503 = 400,
  ) {
    super(message);
  }
}

const lower = (a: string) => a.toLowerCase();

const userRow = (user: string) =>
  db.prepare("SELECT agent_address, agent_key_enc, agent_account_id FROM users WHERE address = ?").get(lower(user)) as
    | { agent_address: string | null; agent_key_enc: string | null; agent_account_id: string | null }
    | undefined;

/** The agent's EVM key (secp256k1), created and stored encrypted on first use. Its address becomes the Hedera alias. */
function ensureAgentKey(user: string): string {
  const existing = userRow(user)?.agent_address;
  if (existing) return existing;
  if (!secretsConfigured()) throw new AgentWalletError("this server has no SECRETS_KEY, so it cannot create agent wallets yet", 503);
  const key = generatePrivateKey();
  const address = privateKeyToAccount(key).address;
  db.prepare("INSERT OR IGNORE INTO users (address) VALUES (?)").run(lower(user));
  // Two tabs racing: only the first UPDATE wins, the other one reads the winner's address.
  db.prepare("UPDATE users SET agent_address = ?, agent_key_enc = ? WHERE address = ? AND agent_address IS NULL").run(address, encryptSecret(key), lower(user));
  return userRow(user)!.agent_address!;
}

/** The user's agent Hedera account (0.0.x), or null until it has been created. */
export const agentAccountId = (user: string): string | null => userRow(user)?.agent_account_id ?? null;

/** The agent's EVM key alias (0x…); MetaMask funding must use this, not the long-zero form of the 0.0.x id. */
export const agentEvmAddress = (user: string): string => ensureAgentKey(user);

/**
 * The address the rest of the app knows the agent wallet by: its Hedera account id once it has one (what it pays from,
 * is paid into, and is capped by), before that the EVM address of its key.
 */
export function ensureAgentWallet(user: string): string {
  const evm = ensureAgentKey(user);
  return agentAccountId(user) ?? evm;
}

function agentKey(user: string): string {
  const row = userRow(user);
  if (!row?.agent_key_enc) throw new AgentWalletError("this user has no agent wallet yet");
  try {
    return decryptSecret(row.agent_key_enc);
  } catch {
    throw new AgentWalletError("your agent wallet's key cannot be read (SECRETS_KEY changed?); the server operator must restore it", 503);
  }
}

/** The user's agent key, for modules that sign contract calls with it. Never log it or send it anywhere. */
export const agentSigningKey = (user: string): `0x${string}` => agentKey(user) as `0x${string}`;

/** Runs `fn` with the user's wallet to itself: no withdrawal or other swap of theirs overlaps it. */
export const withWalletLock = <T>(user: string, fn: () => Promise<T>) => lockFor(user).runExclusive(fn);

const locks = new Map<string, Mutex>();
const lockFor = (user: string) => locks.get(lower(user)) ?? (locks.set(lower(user), new Mutex()), locks.get(lower(user))!);

/**
 * Gives the user's agent wallet its own Hedera account, created by the server's operator account with the agent key's
 * EVM address as alias (one per user: Hedera refuses a second account for the same alias). Returns the account id.
 */
export async function createAgentAccount(user: string, deps: { create?: (key: PrivateKey) => Promise<string> } = {}): Promise<string> {
  return lockFor(user).runExclusive(async () => {
    const existing = agentAccountId(user);
    if (existing) return existing;
    ensureAgentKey(user);
    if (!deps.create && !operatorConfigured())
      throw new AgentWalletError("this server has no HEDERA_OPERATOR_ID / HEDERA_OPERATOR_KEY, so it cannot create agent accounts yet", 503);
    const key = PrivateKey.fromStringECDSA(agentKey(user).replace(/^0x/, ""));
    // The operator pays for the account: bounded per day across all users.
    if (!deps.create) {
      try {
        takeQuota("agent_account", user);
      } catch (err) {
        if (err instanceof QuotaError) throw new AgentWalletError(err.message, 503);
        throw err;
      }
    }
    let id: string;
    try {
      id = await (deps.create ?? createAccountFor)(key);
    } catch (err: any) {
      if (!deps.create) returnQuota("agent_account", user);
      throw new AgentWalletError(`could not create your agent account: ${String(err?.message ?? err).slice(0, 160)}`, 502);
    }
    if (!/^0\.0\.\d+$/.test(id)) throw new AgentWalletError(`the network returned an unexpected account id (${id.slice(0, 40)})`, 502);
    db.prepare("UPDATE users SET agent_account_id = ? WHERE address = ? AND agent_account_id IS NULL").run(id, lower(user));
    return agentAccountId(user)!;
  });
}

const payers = new Map<string, SafePayer>();

/** The user's payer: signs with their agent wallet and answers to the platform's cap and the user's own daily limit. */
export function getAgentPayer(user: string): SafePayer {
  const address = ensureAgentWallet(user);
  const cached = payers.get(lower(user));
  if (cached && cached.address === address) return cached;
  const key = agentKey(user) as `0x${string}`;
  // Without a Hedera account yet the payer still reports address, balance and cap, and refuses to pay.
  const payer = new SafePayer(key, capForUser(user, address), agentAccountId(user), address);
  payers.set(lower(user), payer);
  return payer;
}

/** Payment-asset balance in base units, from the mirror node: HBAR in tinybars, or the token's units. EVM addresses: 0. */
export async function usdcBalance(address: string): Promise<bigint> {
  if (!/^0\.0\.\d+$/.test(address)) return 0n; // an agent wallet without its Hedera account holds nothing yet
  const res = await fetch(`${config.hedera.mirrorUrl}/accounts/${address}?transactions=false`, { signal: AbortSignal.timeout(10_000) });
  if (res.status === 404) return 0n;
  if (!res.ok) throw new Error(`mirror node answered ${res.status}`);
  const body = (await res.json()) as { balance?: { balance?: number | string; tokens?: { token_id?: string; balance?: number | string }[] } };
  if (ASSET === "0.0.0") return BigInt(body.balance?.balance ?? 0);
  const token = body.balance?.tokens?.find((t) => t.token_id === ASSET);
  return BigInt(token?.balance ?? 0);
}

export interface Withdrawal {
  id: number;
  ts: string;
  user_address: string;
  agent_address: string;
  to_address: string;
  amount: string;
  tx_hash: string | null;
  status: "settled" | "failed" | "unknown";
  reason: string | null;
}

export function listWithdrawals(agent?: string): Withdrawal[] {
  const rows = agent
    ? db.prepare("SELECT * FROM withdrawals WHERE lower(agent_address) = ? ORDER BY id DESC").all(lower(agent))
    : db.prepare("SELECT * FROM withdrawals ORDER BY id DESC LIMIT 500").all();
  return rows as Withdrawal[];
}

/**
 * Settles "unknown" withdrawals from the mirror node, like the ledger resolver does for payments: a successful transfer
 * moved (-> settled); one that failed, or never landed before it expired, can never move (-> failed). Returns how many changed.
 */
export async function resolveUnknownWithdrawals(lookup: typeof lookupAuthorization = lookupAuthorization, now?: number): Promise<number> {
  const open = db.prepare("SELECT * FROM withdrawals WHERE status = 'unknown' AND auth_nonce IS NOT NULL ORDER BY id").all() as (Withdrawal & {
    auth_nonce: string;
    valid_before: number;
    signed_at: number;
  })[];
  let changed = 0;
  for (const w of open) {
    try {
      const out = await lookup({ from: w.agent_address, nonce: w.auth_nonce, validBefore: Number(w.valid_before), signedAt: Number(w.signed_at) }, now);
      const update = db.prepare("UPDATE withdrawals SET status = ?, tx_hash = ?, reason = ? WHERE id = ? AND status = 'unknown'");
      if (out.state === "used") changed += update.run("settled", out.txHash, "resolved from chain: the withdrawal was settled", w.id).changes;
      else if (out.state === "unused" && out.expired) changed += update.run("failed", null, "resolved from chain: the transfer never landed, nothing moved", w.id).changes;
    } catch (err: any) {
      console.warn(`[resolver] withdrawal #${w.id}: ${String(err?.shortMessage ?? err?.message ?? err).slice(0, 160)}`);
    }
  }
  return changed;
}

/**
 * Hedera transactions can be submitted for at most 180 s after their valid-start time; after that nothing more can land.
 * The resolver waits a further minute for the mirror node to catch up before it calls a missing transfer failed.
 */
const SETTLED_BY_S = 180 + 60;

/**
 * Sends the payment asset from the user's agent account back to the signed-in wallet: a plain Hedera transfer signed
 * by the agent's key, with the network fee paid by the server's operator. The destination is always the signed-in
 * wallet (its 0.0.x account, or for an EVM wallet its 0x address).
 */
export async function withdraw(
  user: string,
  amount: bigint | "all",
  deps: { transfer?: typeof transferFrom; balance?: (a: string) => Promise<bigint> } = {},
): Promise<Withdrawal> {
  return lockFor(user).runExclusive(async () => {
    const account = agentAccountId(user);
    if (!account) throw new AgentWalletError("your agent wallet has no Hedera account yet, so it holds nothing to withdraw");
    if (!deps.transfer && !operatorConfigured())
      throw new AgentWalletError("this server has no HEDERA_OPERATOR_ID / HEDERA_OPERATOR_KEY, so it cannot send withdrawals yet", 503);
    const held = await (deps.balance ?? usdcBalance)(account);
    const value = amount === "all" ? held : amount;
    if (value <= 0n) throw new AgentWalletError(`your agent wallet has no ${ASSET_SYMBOL} to withdraw`);
    if (value > held) throw new AgentWalletError(`your agent wallet holds ${fromUnits(held)} ${ASSET_SYMBOL}, less than the ${fromUnits(value)} you asked for`);

    const signedAt = Math.floor(Date.now() / 1000);
    const record = (status: Withdrawal["status"], tx: string | null, reason: string | null) => {
      // An "unknown" one keeps its transaction id as the nonce, so the resolver can settle it from the mirror node.
      const info = db
        .prepare("INSERT INTO withdrawals (ts,user_address,agent_address,to_address,amount,tx_hash,status,reason,auth_nonce,valid_before,signed_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
        .run(new Date().toISOString(), lower(user), account, lower(user), value.toString(), tx, status, reason, tx, tx ? signedAt + SETTLED_BY_S : null, signedAt);
      return db.prepare("SELECT * FROM withdrawals WHERE id = ?").get(Number(info.lastInsertRowid)) as Withdrawal;
    };

    let out: TransferOutcome;
    try {
      const key = PrivateKey.fromStringECDSA(agentKey(user).replace(/^0x/, ""));
      out = await (deps.transfer ?? transferFrom)({ from: account, key, to: user, amount: value });
    } catch (err: any) {
      if (err instanceof AgentWalletError) throw err;
      record("failed", null, `could not send: ${String(err?.message ?? err).slice(0, 280)}`);
      throw new AgentWalletError(`could not send the withdrawal (${String(err?.message ?? err).slice(0, 150)}). Nothing was moved.`, 502);
    }
    if (out.outcome === "settled") return record("settled", out.transactionId, null);
    if (out.outcome === "unknown") {
      // It reached the network: it may still land. Say so instead of claiming nothing moved.
      record("unknown", out.transactionId, out.reason);
      throw new AgentWalletError(`could not confirm the withdrawal (${out.reason.slice(0, 150)}); check your balance in a minute before trying again`, 502);
    }
    record("failed", out.transactionId, out.reason);
    throw new AgentWalletError(`the withdrawal was not sent: ${out.reason.slice(0, 200)}. Nothing was moved.`, 502);
  });
}
