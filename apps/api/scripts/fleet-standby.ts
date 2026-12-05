/**
 * Creates the account of a standby seller (today: fx-backup, a second FX seller) and funds it from the operator, so
 * the spawn / prune loop has an honest replacement to propose if fx-rates goes insolvent. The key is generated here,
 * stored encrypted with SECRETS_KEY, and never printed. Restart the API afterwards so the seller's route is mounted.
 *
 *   npm run fleet:standby -w @autark/api -- [serviceId=fx-backup] [fund=2]
 */
import { ASSET_SYMBOL, config, fromUnits, toUnits } from "../src/config.js";
import { createFleetAccount } from "../src/fleet/accounts.js";
import { usdcBalance } from "../src/agents/wallet.js";
import { parsePrivateKey, transferFrom } from "../src/hedera/operator.js";

const STANDBYS = new Set(["fx-backup"]);
const [serviceId = "fx-backup", fund = "2"] = process.argv.slice(2);
if (!STANDBYS.has(serviceId)) throw new Error(`unknown standby ${serviceId}; known: ${[...STANDBYS].join(", ")}`);

(async () => {
  const account = await createFleetAccount({ serviceId, label: serviceId, kind: "standby" });
  console.log(`${serviceId}: account ${account.accountId} (EVM ${account.evm})`);
  const want = toUnits(fund);
  const held = await usdcBalance(account.accountId);
  if (held >= want) {
    console.log(`already holds ${fromUnits(held)} ${ASSET_SYMBOL}; not funding`);
  } else {
    const out = await transferFrom({
      from: config.hedera.operatorId,
      key: parsePrivateKey(config.hedera.operatorKey),
      to: account.accountId,
      amount: want - held,
    });
    console.log(`funding ${fromUnits(want - held)} ${ASSET_SYMBOL} from ${config.hedera.operatorId}: ${out.outcome} ${out.transactionId ?? ""}`);
    if (out.outcome !== "settled") process.exit(1);
  }
  console.log("Restart the API so its route is mounted and probed.");
  process.exit(0);
})();
