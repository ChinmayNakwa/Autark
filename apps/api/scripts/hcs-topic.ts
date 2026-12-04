/**
 * Creates an HCS topic for Export Desk ledger + status events.
 * Prints HCS_LEDGER_TOPIC=0.0.x to paste into apps/api/.env.
 *
 * Usage (from apps/api): npx tsx scripts/hcs-topic.ts
 */
import { AccountId, Client, TopicCreateTransaction } from "@hiero-ledger/sdk";
import { config } from "../src/config.js";
import { operatorConfigured, parsePrivateKey } from "../src/hedera/operator.js";

async function main() {
  if (!operatorConfigured()) {
    console.error("Set HEDERA_OPERATOR_ID and HEDERA_OPERATOR_KEY in apps/api/.env first.");
    process.exit(1);
  }
  const client = Client.forName(config.hedera.network);
  client.setOperator(AccountId.fromString(config.hedera.operatorId), parsePrivateKey(config.hedera.operatorKey));

  const res = await new TopicCreateTransaction()
    .setTopicMemo("autark export desk ledger")
    .execute(client);
  const receipt = await res.getReceipt(client);
  const topicId = receipt.topicId?.toString();
  if (!topicId) {
    console.error("topic created but id missing from receipt");
    process.exit(1);
  }
  const net = config.hedera.network === "mainnet" ? "mainnet" : "testnet";
  console.log(`HCS_LEDGER_TOPIC=${topicId}`);
  console.log(`HashScan: https://hashscan.io/${net}/topic/${topicId}`);
  client.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
