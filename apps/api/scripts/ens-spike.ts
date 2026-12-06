/**
 * Spike: can every user own a resolver of their own? Runs on a scratch name (default autark-lab.eth), never on autark.eth.
 *   SPIKE_KEY=0x<funded Sepolia key> SPIKE_REGISTRY_JSON=<path to forge out/PermissionedRegistry.json> npx tsx scripts/ens-spike.ts
 * Steps: register the scratch name -> deploy a sub-registry for it -> register "alice" there with her own resolver ->
 * show alice (a throwaway key) can edit her name but not "bob"'s, and that an unregistered label still resolves.
 */
import "dotenv/config";
import { readFileSync } from "node:fs";
import {
  ALL_RESOLVER_ROLES, SEPOLIA_ENS, dnsEncode, ethRegistrarAbi, mockErc20Abi, permissionedResolverAbi, readText, registryAbi, textCall, verifiableFactoryAbi,
} from "@autark/ens";
import { type Hex, createPublicClient, createWalletClient, encodeFunctionData, formatEther, http, keccak256, parseEther, toHex, zeroAddress } from "viem";
import { parseAbi } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";

const parent = process.env.SPIKE_PARENT || "autark-lab.eth";
if (parent === "autark.eth") throw new Error("the spike never touches autark.eth");
const label = parent.replace(/\.eth$/, "");
const admin = privateKeyToAccount(process.env.SPIKE_KEY as Hex);
const alice = privateKeyToAccount(generatePrivateKey());
const transport = http(process.env.SEPOLIA_RPC || "https://ethereum-sepolia-rpc.publicnode.com");
const pub = createPublicClient({ chain: sepolia, transport });
const as = (account: typeof admin) => createWalletClient({ chain: sepolia, transport, account });
const DAY = 86400n;
const setSubAbi = parseAbi(["function setSubregistry(uint256 anyId, address registry)"]);
const R = { REGISTRAR: 1n << 0n, SET_SUBREGISTRY: 1n << 20n, SET_RESOLVER: 1n << 24n };
const ADMIN_OF = (r: bigint) => r << 128n;

async function send(what: string, account: typeof admin, tx: Record<string, unknown>) {
  const hash = await as(account).writeContract({ chain: sepolia, account, ...tx } as never);
  const r = await pub.waitForTransactionReceipt({ hash });
  console.log(`  ${what}: ${r.status} ${hash}`);
  if (r.status !== "success") throw new Error(`${what} reverted`);
}
async function expectRevert(what: string, account: typeof admin, tx: Record<string, unknown>) {
  try {
    await as(account).writeContract({ chain: sepolia, account, gas: 300_000n, ...tx } as never).then((h) => pub.waitForTransactionReceipt({ hash: h }).then((r) => { if (r.status === "success") throw new Error("SUCCEEDED"); }));
    console.log(`  ${what}: reverted as expected`);
  } catch (e) {
    if (String((e as Error).message).includes("SUCCEEDED")) { console.log(`  ✗ ${what}: it was allowed (BAD)`); process.exitCode = 1; }
    else console.log(`  ✓ ${what}: refused`);
  }
}
const proxy = async (owner: Hex, who: Hex, salt: string) => {
  const s = BigInt(keccak256(toHex(salt)));
  const addr = await pub.readContract({ address: SEPOLIA_ENS.verifiableFactory, abi: verifiableFactoryAbi, functionName: "predictProxyAddress", args: [admin.address, s] });
  if (!(await pub.getCode({ address: addr }))) {
    const init = encodeFunctionData({ abi: permissionedResolverAbi, functionName: "initialize", args: [[{ account: who, roleBitmap: ALL_RESOLVER_ROLES }], []] });
    await send(`deploy resolver for ${who.slice(0, 8)}`, admin, { address: SEPOLIA_ENS.verifiableFactory, abi: verifiableFactoryAbi, functionName: "deployProxy", args: [SEPOLIA_ENS.permissionedResolverImpl, s, init] });
  }
  return addr as Hex;
};

console.log(`admin ${admin.address}: ${formatEther(await pub.getBalance({ address: admin.address }))} ETH; scratch name ${parent}`);
const rootResolver = await proxy(admin.address, admin.address, `spike-root:${parent}`);

// 1. the scratch name (fleet-style: resolver owned by admin)
const cur = await pub.readContract({ address: SEPOLIA_ENS.ethRegistry, abi: registryAbi, functionName: "getResolver", args: [label] });
if (cur.toLowerCase() !== rootResolver.toLowerCase()) {
  const token = SEPOLIA_ENS.mockUsdc, DURATION = 365n * DAY;
  const [b, p] = await pub.readContract({ address: SEPOLIA_ENS.ethRegistrar, abi: ethRegistrarAbi, functionName: "getRegisterPrice", args: [label, DURATION, token] });
  await send("mint MockUSDC", admin, { address: token, abi: mockErc20Abi, functionName: "mint", args: [admin.address, (b + p) * 2n] });
  await send("approve", admin, { address: token, abi: mockErc20Abi, functionName: "approve", args: [SEPOLIA_ENS.ethRegistrar, b + p] });
  const secret = keccak256(toHex(`${parent}:${Date.now()}`));
  const ref = `0x${"00".repeat(32)}` as Hex;
  const commitment = await pub.readContract({ address: SEPOLIA_ENS.ethRegistrar, abi: ethRegistrarAbi, functionName: "makeCommitment", args: [label, admin.address, secret, zeroAddress, rootResolver, DURATION, ref] });
  await send("commit", admin, { address: SEPOLIA_ENS.ethRegistrar, abi: ethRegistrarAbi, functionName: "commit", args: [commitment] });
  const minAge = await pub.readContract({ address: SEPOLIA_ENS.ethRegistrar, abi: ethRegistrarAbi, functionName: "MIN_COMMITMENT_AGE" });
  console.log(`  waiting ${Number(minAge) + 15}s`);
  await new Promise((r) => setTimeout(r, (Number(minAge) + 15) * 1000));
  await send("register", admin, { address: SEPOLIA_ENS.ethRegistrar, abi: ethRegistrarAbi, functionName: "register", args: [label, admin.address, secret, zeroAddress, rootResolver, DURATION, token, ref] });
}

// 2. a sub-registry for the scratch name, platform (admin) as registrar
const art = JSON.parse(readFileSync(process.env.SPIKE_REGISTRY_JSON as string, "utf8"));
const labelStore = await pub.readContract({ address: SEPOLIA_ENS.ethRegistry, abi: [{ type: "function", name: "LABEL_STORE", inputs: [], outputs: [{ type: "address" }], stateMutability: "view" }], functionName: "LABEL_STORE" });
let sub = (process.env.SPIKE_SUB || "") as Hex;
if (!sub) {
  const dep = await as(admin).deployContract({ chain: sepolia, account: admin, abi: art.abi, bytecode: art.bytecode.object, args: [labelStore, admin.address, R.REGISTRAR | ADMIN_OF(R.REGISTRAR)] });
  sub = (await pub.waitForTransactionReceipt({ hash: dep })).contractAddress as Hex;
}
console.log(`  sub-registry ${sub}  (re-run with SPIKE_SUB=${sub} to reuse it)`);
await send("attach sub-registry to the scratch name", admin, { address: SEPOLIA_ENS.ethRegistry, abi: setSubAbi, functionName: "setSubregistry", args: [BigInt(keccak256(toHex(label))), sub] });

// 3. alice gets her own resolver and her own name; gas for her key
await send("fund alice", admin, { address: alice.address, value: parseEther("0.01"), to: alice.address } as never).catch(async () => {
  const h = await as(admin).sendTransaction({ chain: sepolia, account: admin, to: alice.address, value: parseEther("0.01") });
  await pub.waitForTransactionReceipt({ hash: h });
});
const aliceRes = await proxy(admin.address, alice.address, `spike-alice:${parent}`);
const bobRes = await proxy(admin.address, admin.address, `spike-bob:${parent}`);
const subAbi = art.abi;
const exp = BigInt(Math.floor(Date.now() / 1000)) + 30n * DAY;
await send("register alice", admin, { address: sub, abi: subAbi, functionName: "register", args: ["alice", alice.address, zeroAddress, aliceRes, 0n, exp] });
await send("register bob", admin, { address: sub, abi: subAbi, functionName: "register", args: ["bob", admin.address, zeroAddress, bobRes, 0n, exp] });

// 4. the proof
const aName = `alice.${parent}`, bName = `bob.${parent}`;
await send("alice edits her own name", alice, { address: aliceRes, abi: permissionedResolverAbi, functionName: "setText", args: [dnsEncode(aName), "description", "alice's own firm"] });
console.log(`  read back ${aName} description: ${await readText(pub, aName, "description")}`);
await expectRevert("alice edits bob's name on bob's resolver", alice, { address: bobRes, abi: permissionedResolverAbi, functionName: "setText", args: [dnsEncode(bName), "description", "hacked"] });
await expectRevert("alice edits bob's name on her own resolver", alice, { address: aliceRes, abi: permissionedResolverAbi, functionName: "setText", args: [dnsEncode(bName), "description", "hacked"] });
console.log(`  bob's description is still: ${await readText(pub, bName, "description").catch(() => "(none)")}`);
// unregistered label (like desk/fx/city) under the root resolver
await send("write desk.* on the platform resolver", admin, { address: rootResolver, abi: permissionedResolverAbi, functionName: "multicall", args: [[textCall(`desk.${parent}`, "description", "platform desk")]] }).catch((e) => console.log("  (desk write:", String(e.message).split("\n")[0], ")"));
console.log(`  desk.${parent} resolves to: ${await readText(pub, `desk.${parent}`, "description").catch((e) => "FAILS: " + String(e.message).split("\n")[0])}`);
console.log("done. If alice could only edit her own name and desk still resolves, resolver-per-user works.");
