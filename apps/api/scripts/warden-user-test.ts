/**
 * Live check of a per-user Warden on Sepolia, against a database copy (DB_PATH): provisions the first claimed firm's
 * account, then a routine edit, a held payee change and its cancellation. Prints addresses and hashes only.
 *   DB_PATH=/path/copy.db tsx scripts/warden-user-test.ts
 */
import "../src/config.js";
import { createPublicClient, formatEther, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { config } from "../src/config.js";
import { db } from "../src/db.js";
import { withWarden } from "../src/warden/ctx.js";
import { decide, textEdit, requestPayeeChange, pendingRequests } from "../src/warden/account.js";
import { startProvision, wardenCtxFor } from "../src/warden/userWarden.js";
import { PAYEE_COIN_TYPE } from "@autark/governance";

const row = db.prepare("SELECT user_address, name FROM firm_ens LIMIT 1").get() as { user_address: string; name: string };
const pub = createPublicClient({ chain: sepolia, transport: http(config.ens.rpc) });
const admin = privateKeyToAccount(config.ens.adminKey as `0x${string}`).address;
const bal = async () => pub.getBalance({ address: admin });
const before = await bal();
console.log(`firm ${row.name}\nplatform ${admin} holds ${formatEther(before)} ETH`);
console.log("start:", startProvision(row.user_address));
for (let i = 0; i < 120; i++) {
  await new Promise((r) => setTimeout(r, 5000));
  const s = db.prepare("SELECT state, account, error FROM warden_firms WHERE user_address = ?").get(row.user_address) as any;
  if (s.state !== "provisioning") {
    console.log("state:", s.state, s.account, s.error ?? "");
    break;
  }
}
const ctx = wardenCtxFor(row.user_address);
const after = await bal();
console.log(`setup cost ${formatEther(before - after)} ETH; account ${ctx.account}`);
await withWarden(ctx, async () => {
  const e = await textEdit(row.name, "description", `warden test ${new Date().toISOString()}`);
  console.log("edit:", e.status, e.innerRevert ?? "", e.hash);
  const p = await requestPayeeChange(row.name, "0x000000000000000000000000000000000000dEaD", PAYEE_COIN_TYPE);
  console.log("payee requested, held as #" + p.txId, p.hash);
  console.log("pending:", (await pendingRequests()).map((r) => `${r.txId}:${r.operation}`));
  const d = await decide(BigInt(p.txId), "cancel", "test");
  console.log("cancel:", d.status, d.hash);
  console.log("pending after:", (await pendingRequests()).length);
});
process.exit(0);
