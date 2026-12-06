/**
 * Print HBAR (+ optional HTS) balances for every agent account in .env.
 */
import { AccountBalanceQuery, AccountId, Client, PrivateKey, TokenId } from "@hashgraph/sdk";
import "dotenv/config";

const prefixes = [
  "BUYER",
  "DESK",
  "FX",
  "CITY",
  "BRIEF",
  "HINDI",
  "SENTIMENT",
  "SCRAPER",
  "OVERCHARGE",
  "WRONG_PAYTO",
  "JUNK",
  "INJECTION",
  "CFO",
];

const operatorId = process.env.HEDERA_OPERATOR_ID;
const operatorKeyRaw = process.env.HEDERA_OPERATOR_KEY;
if (!operatorId || !operatorKeyRaw) {
  console.error("Set HEDERA_OPERATOR_ID and HEDERA_OPERATOR_KEY");
  process.exit(1);
}

const client = Client.forTestnet();
let opKey: PrivateKey;
try {
  opKey = PrivateKey.fromStringECDSA(operatorKeyRaw.replace(/^0x/, ""));
} catch {
  opKey = PrivateKey.fromString(operatorKeyRaw);
}
client.setOperator(AccountId.fromString(operatorId), opKey);

const asset = process.env.PAYMENT_ASSET || "0.0.0";

console.log(`Network: testnet · PAYMENT_ASSET=${asset}\n`);

async function withRetry<T>(fn: () => Promise<T>, attempts = 5): Promise<T> {
  let last: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      const msg = (e as Error).message ?? "";
      if (!/BUSY|TIMEOUT|UNAVAILABLE/i.test(msg) || i === attempts - 1) throw e;
      await new Promise((r) => setTimeout(r, 1500 * (i + 1)));
    }
  }
  throw last;
}

for (const prefix of prefixes) {
  const id = process.env[`${prefix}_ACCOUNT_ID`];
  if (!id) {
    console.log(`  ${prefix.padEnd(14)} (missing — run npm run accounts:new)`);
    continue;
  }
  try {
    const bal = await withRetry(() => new AccountBalanceQuery().setAccountId(id).execute(client));
    const hbar = bal.hbars.toString();
    let token = "";
    if (asset !== "0.0.0") {
      const t = bal.tokens?.get(TokenId.fromString(asset));
      token = t ? ` · token ${t.toString()}` : " · token not associated";
    }
    console.log(`  ${prefix.padEnd(14)} ${id.padEnd(14)} ${hbar}${token}`);
  } catch (e) {
    console.log(`  ${prefix.padEnd(14)} ${id.padEnd(14)} error: ${(e as Error).message}`);
  }
  await new Promise((r) => setTimeout(r, 400));
}

client.close();
