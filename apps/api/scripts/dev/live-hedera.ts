/**
 * Live testnet check of the HashPack flow against a running API, with a key from .env standing in for HashPack:
 * it signs exactly what HashPack signs (hedera_signMessage, hedera_signAndExecuteTransaction).
 *
 *   npx tsx scripts/dev/live-hedera.ts signin                # Hedera sign-in, checked against the mirror node
 *   npx tsx scripts/dev/live-hedera.ts account               # operator creates the agent account (costs the operator a fee)
 *   npx tsx scripts/dev/live-hedera.ts fund <tinybars>       # user -> agent account, built by the server, signed here
 *   npx tsx scripts/dev/live-hedera.ts status
 *   npx tsx scripts/dev/live-hedera.ts withdraw [all|units]  # agent account -> user, operator pays the fee
 *
 * USER_ACCOUNT_ID / USER_KEY pick the stand-in account (default: BUYER_ACCOUNT_ID / BUYER_PRIVATE_KEY).
 * API_URL (default http://localhost:4021) and SITE (default http://localhost:3000, must be in SITE_ORIGINS).
 */
import "dotenv/config";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { proto } from "@hiero-ledger/proto";
import { AccountId, Client, PrivateKey, Transaction } from "@hiero-ledger/sdk";
import { prefixMessageToSign } from "../../src/auth/hedera.js";

const API = process.env.API_URL ?? "http://localhost:4021";
const SITE = process.env.SITE ?? "http://localhost:3000";
const user = process.env.USER_ACCOUNT_ID ?? process.env.BUYER_ACCOUNT_ID ?? "";
const rawKey = process.env.USER_KEY ?? process.env.BUYER_PRIVATE_KEY ?? "";
if (!/^0\.0\.\d+$/.test(user) || !rawKey) throw new Error("set USER_ACCOUNT_ID and USER_KEY (or BUYER_ACCOUNT_ID / BUYER_PRIVATE_KEY)");
const key = /^(0x)?[0-9a-fA-F]{64}$/.test(rawKey) ? PrivateKey.fromStringECDSA(rawKey.replace(/^0x/, "")) : PrivateKey.fromString(rawKey);

// The session cookie is kept between runs in the scratch file next to this script (gitignored data/ would also do).
const JAR = new URL("./.live-hedera-cookie", import.meta.url);
let cookie = existsSync(JAR) ? readFileSync(JAR, "utf8").trim() : "";

async function api<T>(method: string, path: string, body?: unknown): Promise<{ status: number; body: T }> {
  const res = await fetch(API + path, {
    method,
    headers: { origin: SITE, "Content-Type": "application/json", ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const set = res.headers.get("set-cookie");
  if (set) {
    cookie = set.split(";")[0];
    writeFileSync(JAR, cookie);
  }
  return { status: res.status, body: (await res.json().catch(() => ({}))) as T };
}

const show = (label: string, r: { status: number; body: unknown }) => console.log(`${label}: HTTP ${r.status}`, JSON.stringify(r.body, null, 1).slice(0, 1500));

async function signin() {
  const q = new URLSearchParams({ address: user, uri: SITE });
  const ch = await api<{ message: string }>("GET", `/auth/challenge?${q}`);
  if (ch.status !== 200) return show("challenge", ch);
  const message = ch.body.message;
  const sig = key.sign(Buffer.from(prefixMessageToSign(message)));
  const pair = key.type === "ED25519" ? { ed25519: sig } : { ECDSASecp256k1: sig };
  const signatureMap = Buffer.from(proto.SignatureMap.encode({ sigPair: [{ pubKeyPrefix: key.publicKey.toBytesRaw(), ...pair }] }).finish()).toString("base64");
  // A wrong key first: must be refused.
  const wrong = PrivateKey.generateECDSA();
  const badMap = Buffer.from(
    proto.SignatureMap.encode({ sigPair: [{ pubKeyPrefix: wrong.publicKey.toBytesRaw(), ECDSASecp256k1: wrong.sign(Buffer.from(prefixMessageToSign(message))) }] }).finish(),
  ).toString("base64");
  show("login with someone else's key", await api("POST", "/auth/login", { message, signatureMap: badMap }));
  show("login with the account's key", await api("POST", "/auth/login", { message, signatureMap }));
  show("me", await api("GET", "/auth/me"));
}

async function fund(units: string) {
  const built = await api<{ transaction: string; transactionId: string; error?: string }>("POST", "/agent/fund-tx", { amount: units });
  if (built.status !== 200) return show("fund-tx", built);
  console.log("server built", built.body.transactionId);
  const tx = Transaction.fromBytes(Buffer.from(built.body.transaction, "base64"));
  const client = Client.forName(process.env.HEDERA_NETWORK || "testnet");
  client.setOperator(AccountId.fromString(user), key); // what HashPack does: sign as the payer, then submit
  const res = await (await tx.sign(key)).execute(client);
  const receipt = await res.getReceipt(client);
  console.log("transfer", res.transactionId.toString(), receipt.status.toString());
  client.close();
}

const [cmd, arg] = process.argv.slice(2);
if (cmd === "signin") await signin();
else if (cmd === "account") show("create agent account", await api("POST", "/agent/account", {}));
else if (cmd === "fund") await fund(arg ?? "100000000");
else if (cmd === "status") show("agent", await api("GET", "/agent"));
else if (cmd === "withdraw") show("withdraw", await api("POST", "/agent/withdraw", { amount: arg ?? "all" }));
else if (cmd !== "run") console.log("usage: signin | account | fund <tinybars> | status | withdraw [all|units] | run [task]");

/** A paid Scout run from the signed-in user's agent account; prints the payments it made. */
if (cmd === "run") {
  const start = await api<{ runId: string; error?: string }>("POST", "/buyer/run", { task: arg ?? "Convert 100 USD to EUR", budget: process.env.RUN_BUDGET ?? "0.001" });
  if (start.status !== 202) show("run", start);
  else {
    for (let i = 0; i < 60; i++) {
      await new Promise((r) => setTimeout(r, 3000));
      const r = await api<any>("GET", `/buyer/runs/${start.body.runId}`);
      if (r.body?.finishedAt) {
        const pays = (r.body.purchases ?? []).map((c: any) => ({ service: c.serviceId, status: c.status, paid: c.paid, tx: c.txHash }));
        console.log("run", start.body.runId, r.body.state, "buyer", r.body.buyer, "spent", r.body.spent, JSON.stringify(pays));
        console.log("answer:", String(r.body.result?.answer ?? r.body.explanation ?? "").slice(0, 400));
        break;
      }
    }
  }
}
