import type { PrivateKey } from "@hiero-ledger/sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  agentAccountId,
  AgentWalletError,
  createAgentAccount,
  ensureAgentWallet,
  getAgentPayer,
  listWithdrawals,
  resolveUnknownWithdrawals,
  withdraw,
} from "../src/agents/wallet.js";
import { ASSET, config } from "../src/config.js";
import { db } from "../src/db.js";
import type { transferFrom } from "../src/hedera/operator.js";

const USER = "0.0.11730783"; // a HashPack-style signed-in account
const EVM_USER = "0x" + "12".repeat(20);

beforeEach(() => {
  config.secretsKey = "ab".repeat(32);
  db.exec("DELETE FROM users; DELETE FROM withdrawals;");
});

const fakeCreate = () => {
  const seen: PrivateKey[] = [];
  const create = vi.fn(async (key: PrivateKey) => {
    seen.push(key);
    return "0.0.777";
  });
  return { create, seen };
};

describe("agent account (created by the operator)", () => {
  it("before the account exists the wallet is known by its key's EVM address and cannot pay", async () => {
    const address = ensureAgentWallet(USER);
    expect(address).toMatch(/^0x[0-9a-fA-F]{40}$/);
    expect(agentAccountId(USER)).toBeNull();
    const payer = getAgentPayer(USER);
    expect(payer.address).toBe(address);
  });

  it("creates one account whose alias is the agent key, and from then on the wallet is that account", async () => {
    const evm = ensureAgentWallet(USER);
    const { create, seen } = fakeCreate();
    expect(await createAgentAccount(USER, { create })).toBe("0.0.777");
    expect(`0x${seen[0].publicKey.toEvmAddress()}`.toLowerCase()).toBe(evm.toLowerCase());
    expect(ensureAgentWallet(USER)).toBe("0.0.777");
    expect(getAgentPayer(USER).address).toBe("0.0.777");
    // A second request (or a second tab) gets the same account, and nothing new is created.
    expect(await createAgentAccount(USER, { create })).toBe("0.0.777");
    const both = await Promise.all([createAgentAccount(USER, { create }), createAgentAccount(USER, { create })]);
    expect(both).toEqual(["0.0.777", "0.0.777"]);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("two racing first requests create the account once", async () => {
    const { create } = fakeCreate();
    const both = await Promise.all([createAgentAccount(EVM_USER, { create }), createAgentAccount(EVM_USER, { create })]);
    expect(both).toEqual(["0.0.777", "0.0.777"]);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("a failed creation saves nothing and can be retried; a malformed id is refused", async () => {
    await expect(createAgentAccount(USER, { create: async () => Promise.reject(new Error("INSUFFICIENT_PAYER_BALANCE")) })).rejects.toThrow(
      /could not create your agent account: INSUFFICIENT_PAYER_BALANCE/,
    );
    expect(agentAccountId(USER)).toBeNull();
    await expect(createAgentAccount(USER, { create: async () => "0x1234" })).rejects.toBeInstanceOf(AgentWalletError);
    expect(agentAccountId(USER)).toBeNull();
    expect(await createAgentAccount(USER, { create: async () => "0.0.42" })).toBe("0.0.42");
  });

  it("without SECRETS_KEY no agent wallet is made", async () => {
    config.secretsKey = "";
    await expect(createAgentAccount(USER, { create: fakeCreate().create })).rejects.toThrow(/SECRETS_KEY/);
  });
});

describe("withdraw from the agent account", () => {
  const withAccount = async (user = USER) => createAgentAccount(user, { create: async () => "0.0.777" });
  const transfer = (out: Awaited<ReturnType<typeof transferFrom>>) => vi.fn(async (_opts: Parameters<typeof transferFrom>[0]) => out);

  it("sends everything to the signed-in account and records the transfer", async () => {
    await withAccount();
    const t = transfer({ outcome: "settled", transactionId: "0.0.11684180@1700000000.1" });
    const w = await withdraw(USER, "all", { transfer: t, balance: async () => 5_000_000n });
    expect(t).toHaveBeenCalledTimes(1);
    expect(t.mock.calls[0][0]).toMatchObject({ from: "0.0.777", to: USER, amount: 5_000_000n });
    expect(w).toMatchObject({ status: "settled", amount: "5000000", agent_address: "0.0.777", to_address: USER, tx_hash: "0.0.11684180@1700000000.1" });
    expect(listWithdrawals("0.0.777")).toHaveLength(1);
  });

  it("an EVM wallet user gets it at their 0x address", async () => {
    await withAccount(EVM_USER);
    const t = transfer({ outcome: "settled", transactionId: "0.0.1@1.1" });
    await withdraw(EVM_USER, 100n, { transfer: t, balance: async () => 500n });
    expect(t.mock.calls[0][0]).toMatchObject({ to: EVM_USER, amount: 100n });
  });

  it("refuses with no account, nothing held, or more than is held, and sends nothing", async () => {
    const t = transfer({ outcome: "settled", transactionId: "x" });
    await expect(withdraw(USER, "all", { transfer: t, balance: async () => 10n })).rejects.toThrow(/no Hedera account/);
    await withAccount();
    await expect(withdraw(USER, "all", { transfer: t, balance: async () => 0n })).rejects.toThrow(/nothing|no HBAR|to withdraw/);
    await expect(withdraw(USER, 11n, { transfer: t, balance: async () => 10n })).rejects.toThrow(/less than/);
    expect(t).not.toHaveBeenCalled();
    expect(listWithdrawals()).toHaveLength(0);
  });

  it("a transfer the network refused is recorded as failed, nothing moved", async () => {
    await withAccount();
    const t = transfer({ outcome: "failed", transactionId: "0.0.1@2.2", reason: "refused by the network: INSUFFICIENT_ACCOUNT_BALANCE" });
    await expect(withdraw(USER, 10n, { transfer: t, balance: async () => 10n })).rejects.toThrow(/Nothing was moved/);
    expect(listWithdrawals()[0]).toMatchObject({ status: "failed" });
  });

  it("an outcome that was not read is 'unknown', and the resolver settles it from the mirror node", async () => {
    await withAccount();
    const t = transfer({ outcome: "unknown", transactionId: "0.0.1@3.3", reason: "timeout" });
    await expect(withdraw(USER, 10n, { transfer: t, balance: async () => 10n })).rejects.toThrow(/check your balance/);
    expect(listWithdrawals()[0]).toMatchObject({ status: "unknown", tx_hash: "0.0.1@3.3" });

    // Still within its validity window and not on the mirror yet: left alone.
    const lookup = vi.fn(async () => ({ state: "unknown" as const }));
    expect(await resolveUnknownWithdrawals(lookup)).toBe(0);
    expect((lookup.mock.calls[0] as any[])[0]).toMatchObject({ nonce: "0.0.1@3.3" });

    expect(await resolveUnknownWithdrawals(async () => ({ state: "used", txHash: "0.0.1-3-3" }))).toBe(1);
    expect(listWithdrawals()[0]).toMatchObject({ status: "settled", tx_hash: "0.0.1-3-3" });
  });

  it("one that never landed before it expired is resolved as failed", async () => {
    await withAccount();
    await expect(
      withdraw(USER, 10n, { transfer: transfer({ outcome: "unknown", transactionId: "0.0.1@4.4", reason: "timeout" }), balance: async () => 10n }),
    ).rejects.toThrow();
    expect(await resolveUnknownWithdrawals(async () => ({ state: "unused", expired: true }))).toBe(1);
    expect(listWithdrawals()[0]).toMatchObject({ status: "failed" });
  });
});

describe("GET /agent and POST /agent/account", async () => {
  const { agent } = await import("../src/agents/routes.js");
  const { createSession } = await import("../src/auth/session.js");
  const { SESSION_COOKIE } = await import("../src/http/cors.js");
  const cookie = () => `${SESSION_COOKIE}=${createSession(USER).token}`;

  it("shows no account until one is made, and refuses to make one without an operator", async () => {
    const saved = { ...config.hedera };
    config.hedera.operatorId = "";
    config.hedera.operatorKey = "";
    try {
      const c = cookie();
      const before = (await (await agent.request("/", { headers: { cookie: c } })).json()) as any;
      expect(before).toMatchObject({ user: USER, accountId: null, canCreateAccount: false, balance: "0" });
      expect(before.address).toMatch(/^0x/);
      const res = await agent.request("/account", { method: "POST", headers: { cookie: c } });
      expect(res.status).toBe(503);
      expect(((await res.json()) as any).error).toMatch(/HEDERA_OPERATOR_ID/);

      await createAgentAccount(USER, { create: async () => "0.0.777" });
      const after = (await (await agent.request("/", { headers: { cookie: c } })).json()) as any;
      expect(after).toMatchObject({ address: "0.0.777", accountId: "0.0.777", canCreateAccount: false });
      expect(after.explorer).toBe(`https://hashscan.io/${config.hedera.network}/account/0.0.777`);
    } finally {
      Object.assign(config.hedera, saved);
    }
  });

  it("needs a signed-in user", async () => {
    expect((await agent.request("/account", { method: "POST" })).status).toBe(401);
  });
});

describe("POST /agent/fund-tx", async () => {
  const { agent } = await import("../src/agents/routes.js");
  const { createSession } = await import("../src/auth/session.js");
  const { SESSION_COOKIE } = await import("../src/http/cors.js");
  const { Transaction, TransferTransaction } = await import("@hiero-ledger/sdk");
  const post = (user: string, body: unknown) =>
    agent.request("/fund-tx", {
      method: "POST",
      headers: { cookie: `${SESSION_COOKIE}=${createSession(user).token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

  it("builds an unsigned transfer from the signed-in account to its agent account, paid by the user", async () => {
    await createAgentAccount(USER, { create: async () => "0.0.777" });
    const res = await post(USER, { amount: "250000000" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { transaction: string; transactionId: string; from: string; to: string };
    expect(body).toMatchObject({ from: USER, to: "0.0.777" });
    const tx = Transaction.fromBytes(Buffer.from(body.transaction, "base64")) as InstanceType<typeof TransferTransaction>;
    expect(tx).toBeInstanceOf(TransferTransaction);
    expect(tx.transactionId?.accountId?.toString()).toBe(USER); // the user pays the fee
    // The raw bytes: one signed transaction per node it may be sent to, none carrying a signature (the wallet signs).
    const { proto } = await import("@hiero-ledger/proto");
    const list = proto.TransactionList.decode(Buffer.from(body.transaction, "base64")).transactionList;
    expect(list.length).toBeGreaterThan(0);
    for (const t of list) expect(proto.SignedTransaction.decode(t.signedTransactionBytes!).sigMap?.sigPair ?? []).toHaveLength(0);
    // The configured payment asset moves: HBAR as a plain transfer, a token as that token's transfer.
    const transfer = proto.TransactionBody.decode(proto.SignedTransaction.decode(list[0].signedTransactionBytes!).bodyBytes!).cryptoTransfer!;
    const rows = ASSET === "0.0.0" ? transfer.transfers?.accountAmounts : transfer.tokenTransfers?.find((t) => `0.0.${t.token?.tokenNum}` === ASSET)?.transfers;
    const moves = (rows ?? []).map((r) => [`0.0.${r.accountID?.accountNum}`, String(r.amount)]);
    expect(moves).toHaveLength(2);
    expect(moves).toEqual(expect.arrayContaining([[USER, "-250000000"], ["0.0.777", "250000000"]]));
  });

  it("refuses an EVM wallet, a user without an agent account, and a bad amount", async () => {
    expect((await post(EVM_USER, { amount: "1" })).status).toBe(400);
    expect((await post(USER, { amount: "1" })).status).toBe(409);
    await createAgentAccount(USER, { create: async () => "0.0.777" });
    for (const amount of ["0", "-5", "1.5", "abc", "9".repeat(30)]) expect((await post(USER, { amount })).status).toBe(400);
  });
});
