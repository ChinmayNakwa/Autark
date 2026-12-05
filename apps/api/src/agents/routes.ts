import { mirrorTransactionId } from "@autark/rail-hedera";
import { Hono } from "hono";
import { currentUser } from "../auth/routes.js";
import { ASSET, ASSET_SYMBOL, config, EXPLORER_TX, fromUnits, NETWORK } from "../config.js";
import { isHederaAccount } from "../auth/hedera.js";
import { fundingTransaction, operatorConfigured } from "../hedera/operator.js";
import { hasActiveRun } from "../buyer/scout.js";
import { hasActiveChain } from "../chains/chains.js";
import { HostedError, listModels, savedKeys } from "../hosted/agents.js";
import { clearPlannerLlm, plannerLlmInfo, savePlannerLlm } from "./llm.js";
import { capForWallet } from "../x402/spendCap.js";
import { AgentWalletError, agentAccountId, agentEvmAddress, createAgentAccount, ensureAgentWallet, listWithdrawals, usdcBalance, withdraw } from "./wallet.js";

const hashscan = (path: string) => `https://hashscan.io/${config.hedera.network}/${path}`;

/** The signed-in user's agent wallet: its Hedera account, balance, spend cap, withdraw. */
export const agent = new Hono();

agent.get("/", async (c) => {
  const me = currentUser(c);
  if (!me) return c.json({ error: "sign in with your wallet first" }, 401);
  try {
    const address = ensureAgentWallet(me);
    const accountId = agentAccountId(me);
    let balance: bigint | null = null;
    let balanceError: string | null = null;
    try {
      balance = await usdcBalance(address);
    } catch (err: any) {
      balanceError = `could not read the balance from the chain: ${String(err?.shortMessage ?? err?.message ?? err).slice(0, 120)}`;
    }
    return c.json({
      user: me,
      address,
      // EVM alias of the agent key — required for MetaMask → agent HBAR transfers (long-zero 0.0.x ids fail on Hashio).
      evmAddress: agentEvmAddress(me),
      // null until the user creates it (POST /agent/account); until then the wallet cannot be funded or pay.
      accountId,
      canCreateAccount: !accountId && operatorConfigured(),
      network: NETWORK,
      asset: ASSET,
      balance: balance?.toString() ?? null,
      balanceUsdc: balance === null ? null : fromUnits(balance),
      balanceError,
      spendCap: capForWallet(address).status(),
      // The user's own model provider settings for planning (never the key); null = their runs plan on the server's key.
      plannerLlm: plannerLlmInfo(me),
      explorer: hashscan(`account/${address}`),
      withdrawals: listWithdrawals(address).slice(0, 10).map((w) => ({ ...w, amount_usdc: fromUnits(w.amount), explorer: w.tx_hash ? EXPLORER_TX + mirrorTransactionId(w.tx_hash) : null })),
    });
  } catch (err) {
    if (err instanceof AgentWalletError) return c.json({ error: err.message }, err.status);
    throw err;
  }
});

/** Creates the agent wallet's Hedera account (once per user; the server's operator pays for it). */
agent.post("/account", async (c) => {
  const me = currentUser(c);
  if (!me) return c.json({ error: "sign in with your wallet first" }, 401);
  try {
    const accountId = await createAgentAccount(me);
    return c.json({ accountId, explorer: hashscan(`account/${accountId}`) });
  } catch (err) {
    if (err instanceof AgentWalletError) return c.json({ error: err.message }, err.status);
    throw err;
  }
});

/**
 * The transfer that funds the agent account from the signed-in Hedera account, unsigned: the user's wallet shows it,
 * signs it and submits it. Only for users signed in with a Hedera account (an EVM wallet funds over the JSON-RPC relay).
 */
agent.post("/fund-tx", async (c) => {
  const me = currentUser(c);
  if (!me) return c.json({ error: "sign in with your wallet first" }, 401);
  if (!isHederaAccount(me)) return c.json({ error: "only a Hedera account (0.0.x) can fund through this route" }, 400);
  const account = agentAccountId(me);
  if (!account) return c.json({ error: "create your agent wallet's Hedera account first" }, 409);
  const body = await c.req.json().catch(() => ({}));
  const raw = String(body?.amount ?? "");
  if (!/^\d{1,18}$/.test(raw) || BigInt(raw) <= 0n) return c.json({ error: `amount must be a positive number of ${ASSET_SYMBOL} smallest units` }, 400);
  return c.json({ ...fundingTransaction({ from: me, to: account, amount: BigInt(raw) }), from: me, to: account, amount: raw });
});

agent.post("/withdraw", async (c) => {
  const me = currentUser(c);
  if (!me) return c.json({ error: "sign in with your wallet first" }, 401);
  const body = await c.req.json().catch(() => ({}));
  const raw = String(body?.amount ?? "all");
  if (raw !== "all" && !/^\d+$/.test(raw)) return c.json({ error: `amount must be "all" or a number of ${ASSET_SYMBOL} smallest units` }, 400);
  if (hasActiveRun(me) || hasActiveChain(me)) return c.json({ error: "a run or one of your chains is still paying from your agent wallet; wait for it to finish before withdrawing" }, 409);
  try {
    const w = await withdraw(me, raw === "all" ? "all" : BigInt(raw));
    return c.json({ ...w, amount_usdc: fromUnits(w.amount), explorer: w.tx_hash ? EXPLORER_TX + mirrorTransactionId(w.tx_hash) : null });
  } catch (err) {
    if (err instanceof AgentWalletError) return c.json({ error: err.message }, err.status);
    throw err;
  }
});

/** Save (and check with one tiny call) the signed-in user's own model key, host and model for Scout's planning. */
agent.put("/llm", async (c) => {
  const me = currentUser(c);
  if (!me) return c.json({ error: "sign in with your wallet first" }, 401);
  const body = await c.req.json().catch(() => ({}));
  try {
    return c.json(await savePlannerLlm(body, me));
  } catch (err: any) {
    if (err instanceof HostedError) return c.json({ error: err.message }, err.status);
    if (err?.name === "ZodError") return c.json({ error: "invalid settings", issues: err.issues }, 400);
    throw err;
  }
});

/** The API keys this wallet saved (planning key, LLM agents, chains), by reference and host. Never the keys. */
agent.get("/keys", (c) => {
  const me = currentUser(c);
  if (!me) return c.json({ error: "sign in with your wallet first" }, 401);
  return c.json({ keys: savedKeys(me) });
});

/** A provider's model list, asked with the pasted key or a saved one: { host, apiKey? , keyFrom? }. */
agent.post("/models", async (c) => {
  const me = currentUser(c);
  if (!me) return c.json({ error: "sign in with your wallet first" }, 401);
  const body = await c.req.json().catch(() => ({}));
  try {
    return c.json(await listModels(body, me));
  } catch (err: any) {
    if (err instanceof HostedError) return c.json({ error: err.message }, err.status);
    if (err?.name === "ZodError") return c.json({ error: "invalid request", issues: err.issues }, 400);
    throw err;
  }
});

agent.delete("/llm", (c) => {
  const me = currentUser(c);
  if (!me) return c.json({ error: "sign in with your wallet first" }, 401);
  clearPlannerLlm(me);
  return c.json({ ok: true });
});
