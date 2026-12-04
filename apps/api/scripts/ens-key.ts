/**
 * Creates the Sepolia key that owns the ENS names (ENS_ADMIN_KEY) and writes it into apps/api/.env, keeping any key
 * already there. Prints only the address and its Sepolia ETH balance: fund that address from a Sepolia faucet.
 *
 *   npx tsx scripts/ens-key.ts
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createPublicClient, formatEther, http } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";

const ENV = new URL("../.env", import.meta.url);
let text = existsSync(ENV) ? readFileSync(ENV, "utf8") : "";
const get = (k: string) => text.match(new RegExp(`^${k}=(.*)$`, "m"))?.[1]?.trim() ?? "";
const set = (k: string, v: string) => {
  text = new RegExp(`^${k}=.*$`, "m").test(text) ? text.replace(new RegExp(`^${k}=.*$`, "m"), `${k}=${v}`) : `${text.trimEnd()}\n${k}=${v}\n`;
};

let key = get("ENS_ADMIN_KEY");
const created = !key;
if (created) {
  key = generatePrivateKey();
  set("ENS_ADMIN_KEY", key);
}
if (!get("SEPOLIA_RPC")) set("SEPOLIA_RPC", "https://ethereum-sepolia-rpc.publicnode.com");
if (!get("ENS_PARENT_NAME")) set("ENS_PARENT_NAME", "autark.eth");
writeFileSync(ENV, text);

const address = privateKeyToAccount(key as `0x${string}`).address;
const client = createPublicClient({ chain: sepolia, transport: http(get("SEPOLIA_RPC")) });
const balance = await client.getBalance({ address });
console.log(`${created ? "Created" : "Kept"} ENS_ADMIN_KEY in apps/api/.env`);
console.log(`ENS admin address (Sepolia): ${address}`);
console.log(`Sepolia ETH balance: ${formatEther(balance)}`);
