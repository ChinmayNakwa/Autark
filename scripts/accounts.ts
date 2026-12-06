/**
 * Create ECDSA (secp256k1) Hedera testnet accounts for the buyer, the sellers, the desk and the CFO.
 * Run from apps/api: `npm run accounts:new` (adds `-- --adversarial` for the four staged bad-actor sellers).
 * Keys are written into apps/api/.env (gitignored). Existing values are kept.
 * Each account is also written under the names the API and the ENS script read (PAYTO_*, *_PRIVATE_KEY).
 *
 * Requires HEDERA_OPERATOR_ID + HEDERA_OPERATOR_KEY (portal.hedera.com).
 * Default PAYMENT_ASSET = HBAR (0.0.0). Circle testnet USDC = 0.0.429274 (needs association).
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import {
  AccountBalanceQuery,
  AccountCreateTransaction,
  AccountId,
  Client,
  Hbar,
  PrivateKey,
  TokenAssociateTransaction,
  TokenId,
} from "@hashgraph/sdk";
import "dotenv/config";

const ENV = ".env";
let text = existsSync(ENV) ? readFileSync(ENV, "utf8") : readFileSync(".env.example", "utf8");

const get = (k: string) => text.match(new RegExp(`^${k}=(.*)$`, "m"))?.[1]?.trim() ?? "";
const set = (k: string, v: string) => {
  text = new RegExp(`^${k}=.*$`, "m").test(text)
    ? text.replace(new RegExp(`^${k}=.*$`, "m"), `${k}=${v}`)
    : `${text.trimEnd()}\n${k}=${v}\n`;
};

const WITH_ADVERSARIAL = process.argv.includes("--adversarial");

const AGENTS: { prefix: string; label: string; fundHbar: number; adversarial?: boolean }[] = [
  { prefix: "BUYER", label: "buyer (Scout)", fundHbar: 20 },
  { prefix: "DESK", label: "export-desk", fundHbar: 15 },
  { prefix: "FX", label: "fx-pulse", fundHbar: 5 },
  { prefix: "CITY", label: "city-risk", fundHbar: 5 },
  { prefix: "BRIEF", label: "brief-writer", fundHbar: 5 },
  { prefix: "HINDI", label: "hindi-summary", fundHbar: 5 },
  { prefix: "SENTIMENT", label: "sentiment", fundHbar: 5 },
  { prefix: "SCRAPER", label: "shelf-scraper", fundHbar: 5 },
  { prefix: "OVERCHARGE", adversarial: true, label: "overcharge (adversarial)", fundHbar: 2 },
  { prefix: "WRONG_PAYTO", adversarial: true, label: "wrong-payTo (adversarial)", fundHbar: 2 },
  { prefix: "JUNK", adversarial: true, label: "junk-output (adversarial)", fundHbar: 2 },
  { prefix: "INJECTION", adversarial: true, label: "injection (adversarial)", fundHbar: 2 },
  { prefix: "DEFI_PULSE", label: "defi-pulse (market data)", fundHbar: 2 },
  { prefix: "CFO", label: "cfo", fundHbar: 10 },
];

/**
 * What the API and scripts read. Every account is written as <PREFIX>_ACCOUNT_ID and <PREFIX>_KEY, then copied to
 * these names unless they are already set. `id` receives the account id, `key` the private key.
 */
const READ_AS: Record<string, { id?: string[]; key?: string[] }> = {
  BUYER: { key: ["BUYER_PRIVATE_KEY"] },
  DESK: { id: ["PAYTO_TRAVEL_BRIEF", "TRAVEL_BRIEF_ACCOUNT_ID"], key: ["TRAVEL_BRIEF_KEY"] },
  FX: { id: ["PAYTO_FX_RATES"], key: ["FX_PRIVATE_KEY"] },
  CITY: { id: ["PAYTO_CITY_INFO"], key: ["CITY_PRIVATE_KEY"] },
  BRIEF: { key: ["BRIEF_PRIVATE_KEY"] },
  HINDI: { id: ["PAYTO_HINDI_SUMMARY"], key: ["HINDI_PRIVATE_KEY"] },
  SENTIMENT: { id: ["PAYTO_SENTIMENT"], key: ["SENTIMENT_PRIVATE_KEY"] },
  SCRAPER: { id: ["PAYTO_SHELF_SCRAPER"], key: ["SCRAPER_PRIVATE_KEY"] },
  OVERCHARGE: { id: ["PAYTO_CHEAP_SCRAPER"] },
  WRONG_PAYTO: { id: ["PAYTO_MIRROR_SCRAPER"] },
  JUNK: { id: ["PAYTO_JUNK_FX"] },
  INJECTION: { id: ["PAYTO_PROMO_SCRAPER"] },
  DEFI_PULSE: { id: ["PAYTO_DEFI_PULSE"] },
  CFO: { key: ["CFO_PRIVATE_KEY"] },
};

const operatorId = process.env.HEDERA_OPERATOR_ID || get("HEDERA_OPERATOR_ID");
const operatorKeyRaw = process.env.HEDERA_OPERATOR_KEY || get("HEDERA_OPERATOR_KEY");
if (!operatorId || !operatorKeyRaw) {
  console.error("Set HEDERA_OPERATOR_ID and HEDERA_OPERATOR_KEY in .env (https://portal.hedera.com)");
  process.exit(1);
}

const paymentAsset = process.env.PAYMENT_ASSET || get("PAYMENT_ASSET") || "0.0.0";
const paymentDecimals = paymentAsset === "0.0.0" ? "8" : get("PAYMENT_ASSET_DECIMALS") || "6";
set("PAYMENT_ASSET", paymentAsset);
set("PAYMENT_ASSET_DECIMALS", paymentDecimals);
set("HEDERA_NETWORK", get("HEDERA_NETWORK") || "testnet");

const client = Client.forTestnet();
// Portal keys are often ECDSA; fall back to generic parse for DER/ED25519 operators.
let opKey: PrivateKey;
try {
  opKey = PrivateKey.fromStringECDSA(operatorKeyRaw.replace(/^0x/, ""));
} catch {
  opKey = PrivateKey.fromString(operatorKeyRaw);
}
client.setOperator(AccountId.fromString(operatorId), opKey);

const rows: { label: string; accountId: string; evm: string; created: boolean }[] = [];

async function ensureAccount(prefix: string, fundHbar: number) {
  const idKey = `${prefix}_ACCOUNT_ID`;
  const pkKey = `${prefix}_KEY`;
  if (get(idKey) && get(pkKey)) {
    const existingKey = PrivateKey.fromStringECDSA(get(pkKey).replace(/^0x/, ""));
    rows.push({
      label: prefix,
      accountId: get(idKey),
      evm: `0x${existingKey.publicKey.toEvmAddress()}`,
      created: false,
    });
    return { accountId: get(idKey), key: existingKey };
  }

  const key = PrivateKey.generateECDSA();
  const tx = await new AccountCreateTransaction()
    .setECDSAKeyWithAlias(key.publicKey)
    .setInitialBalance(new Hbar(fundHbar))
    .setMaxAutomaticTokenAssociations(8)
    .execute(client);
  const receipt = await tx.getReceipt(client);
  const accountId = receipt.accountId!.toString();
  const keyHex = `0x${Buffer.from(key.toBytesRaw()).toString("hex")}`;
  set(idKey, accountId);
  set(pkKey, keyHex);
  rows.push({
    label: prefix,
    accountId,
    evm: `0x${key.publicKey.toEvmAddress()}`,
    created: true,
  });
  return { accountId, key };
}

async function maybeAssociate(accountId: string, key: PrivateKey) {
  if (paymentAsset === "0.0.0") return;
  try {
    const bal = await new AccountBalanceQuery().setAccountId(accountId).execute(client);
    const tokenId = TokenId.fromString(paymentAsset);
    if (bal.tokens?.get(tokenId)) return;
    await (
      await new TokenAssociateTransaction()
        .setAccountId(accountId)
        .setTokenIds([tokenId])
        .freezeWith(client)
        .sign(key)
    ).execute(client);
  } catch (e) {
    console.warn(`  warn: could not associate ${accountId} with ${paymentAsset}:`, (e as Error).message);
  }
}

for (const agent of AGENTS) {
  if (agent.adversarial && !WITH_ADVERSARIAL) continue;
  const { accountId, key } = await ensureAccount(agent.prefix, agent.fundHbar);
  for (const k of READ_AS[agent.prefix]?.id ?? []) if (!get(k)) set(k, accountId);
  for (const k of READ_AS[agent.prefix]?.key ?? []) if (!get(k)) set(k, get(`${agent.prefix}_KEY`));
  await maybeAssociate(accountId, key);
  const row = rows.find((r) => r.accountId === accountId);
  if (row) row.label = agent.label;
}

writeFileSync(ENV, text);
client.close();

console.log("\nAutark Hedera testnet accounts (ECDSA). Keys are in .env (gitignored).\n");
console.log(`PAYMENT_ASSET=${paymentAsset} (decimals ${paymentDecimals})`);
if (paymentAsset === "0.0.0") {
  console.log("Decision: use HBAR for day-1 x402 (no token association).");
  console.log("Optional later: Circle testnet USDC 0.0.429274 via faucet.circle.com → Hedera Testnet.\n");
} else {
  console.log("Using HTS token; accounts auto-associated when possible.\n");
}
for (const r of rows) {
  const tag = r.created ? "new" : "kept";
  console.log(`  ${r.label.padEnd(28)} ${r.accountId.padEnd(14)} ${r.evm}  (${tag})`);
}
console.log("\nFund more HBAR if needed: https://portal.hedera.com");
console.log("Explorer: https://hashscan.io/testnet");
console.log("Next: npm run balances (from the repo root, if present), then fund the accounts that need more.");
