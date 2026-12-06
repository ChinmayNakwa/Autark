/**
 * Gives ENS_PARENT_NAME (autark.eth) a sub-registry, so each firm can have its own label with its own resolver
 * (proved on autark-lab.eth by scripts/ens-spike.ts). Existing fleet names (desk, cfo, fx, ...) are not registered there:
 * a label with no entry keeps resolving through the parent's resolver, exactly as before.
 *   ENS_ADMIN_KEY (owner of the name) in apps/api/.env; SPIKE_REGISTRY_JSON=<forge out/PermissionedRegistry.json>
 *   npx tsx scripts/ens-subregistry.ts           checks and prints the plan
 *   npx tsx scripts/ens-subregistry.ts --go      deploys the sub-registry, attaches it, re-checks the fleet names
 * The deployer (ENS_ADMIN_KEY) becomes the sub-registry's registrar: it is the platform signer that registers firm labels.
 */
import "dotenv/config";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { SEPOLIA_ENS, readText, registryAbi } from "@autark/ens";
import { type Hex, createPublicClient, createWalletClient, http, keccak256, parseAbi, toHex, zeroAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";

const GO = process.argv.includes("--go");
const parent = process.env.ENS_PARENT_NAME || "autark.eth";
const label = parent.replace(/\.eth$/, "");
if (!process.env.ENS_ADMIN_KEY) throw new Error("ENS_ADMIN_KEY is not set");
const account = privateKeyToAccount(process.env.ENS_ADMIN_KEY as Hex);
const transport = http(process.env.SEPOLIA_RPC || "https://ethereum-sepolia-rpc.publicnode.com");
const pub = createPublicClient({ chain: sepolia, transport });
const wallet = createWalletClient({ chain: sepolia, transport, account });
const subAbi = parseAbi(["function setSubregistry(uint256 anyId, address registry)", "function ownerOf(uint256 id) view returns (address)"]);
const labelStoreAbi = parseAbi(["function LABEL_STORE() view returns (address)"]);
const ENV = new URL("../.env", import.meta.url);

const fleetNow = async () => {
  let labels: string[] = [];
  try { labels = JSON.parse((await readText(pub, parent, "agent-fleet")) || "[]"); } catch { /* none */ }
  return Promise.all(labels.map(async (l) => [l, await readText(pub, `${l}.${parent}`, "agent-endpoint[web]").catch(() => null)] as const));
};

const current = await pub.readContract({ address: SEPOLIA_ENS.ethRegistry, abi: registryAbi, functionName: "getSubregistry", args: [label] });
const before = await fleetNow();
console.log(`signer ${account.address}; ${parent} sub-registry now: ${current}`);
console.log(`fleet names resolving before: ${before.filter(([, d]) => d).length}/${before.length}`);
if (current !== zeroAddress) { console.log("already has a sub-registry; nothing to do"); process.exit(0); }
if (!GO) { console.log("dry run. Re-run with --go to deploy and attach."); process.exit(0); }

const art = JSON.parse(readFileSync(process.env.SPIKE_REGISTRY_JSON as string, "utf8"));
const store = await pub.readContract({ address: SEPOLIA_ENS.ethRegistry, abi: labelStoreAbi, functionName: "LABEL_STORE" });
const REGISTRAR = 1n << 0n;
const dep = await wallet.deployContract({ abi: art.abi, bytecode: art.bytecode.object, args: [store, account.address, REGISTRAR | (REGISTRAR << 128n)] });
const sub = (await pub.waitForTransactionReceipt({ hash: dep })).contractAddress as Hex;
console.log(`sub-registry ${sub}`);
const t = await wallet.writeContract({ address: SEPOLIA_ENS.ethRegistry, abi: subAbi, functionName: "setSubregistry", args: [BigInt(keccak256(toHex(label))), sub] });
await pub.waitForTransactionReceipt({ hash: t });
console.log(`attached: https://sepolia.etherscan.io/tx/${t}`);
const text = existsSync(ENV) ? readFileSync(ENV, "utf8") : "";
writeFileSync(ENV, /^ENS_SUBREGISTRY=/m.test(text) ? text.replace(/^ENS_SUBREGISTRY=.*$/m, `ENS_SUBREGISTRY=${sub}`) : `${text.trimEnd()}\nENS_SUBREGISTRY=${sub}\n`);
const after = await fleetNow();
const broken = after.filter(([n, d], i) => before[i][1] && !d).map(([n]) => n);
console.log(broken.length ? `✗ these names stopped resolving: ${broken.join(", ")}` : `✓ all ${after.filter(([, d]) => d).length} fleet names still resolve`);
