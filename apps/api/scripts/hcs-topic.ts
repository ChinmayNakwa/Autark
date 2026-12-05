/**
 * Creates an HCS topic and prints the line to paste into apps/api/.env.
 *
 *   npx tsx scripts/hcs-topic.ts        Export Desk ledger + status events  (HCS_LEDGER_TOPIC)
 *   npx tsx scripts/hcs-topic.ts cfo    the CFO's decision audit trail      (CFO_AUDIT_TOPIC)
 *
 * The CFO's topic gets the operator's key as its submit key, so only this server can write to the audit trail.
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

  const cfo = process.argv[2] === "cfo";
  const tx = new TopicCreateTransaction().setTopicMemo(cfo ? "autark cfo decisions (cfo.autark.eth)" : "autark export desk ledger");
  if (cfo) tx.setSubmitKey(parsePrivateKey(config.hedera.operatorKey).publicKey);
  const res = await tx.execute(client);
  const receipt = await res.getReceipt(client);
  const topicId = receipt.topicId?.toString();
  if (!topicId) {
    console.error("topic created but id missing from receipt");
    process.exit(1);
  }
  const net = config.hedera.network === "mainnet" ? "mainnet" : "testnet";
  console.log(`${cfo ? "CFO_AUDIT_TOPIC" : "HCS_LEDGER_TOPIC"}=${topicId}`);
  console.log(`HashScan: https://hashscan.io/${net}/topic/${topicId}`);
  client.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
