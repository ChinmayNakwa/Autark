/**
 * Live attack drills on a fleet name (Sepolia). Undo with `npx tsx scripts/ens-register.ts`, which rewrites what differs.
 *
 *   npx tsx scripts/dev/ens-tamper.ts addr <label> <0.0.x>      only the payment address changes: the records disagree
 *   npx tsx scripts/dev/ens-tamper.ts repoint <label> <0.0.x>   payment address and agent-context both name the new payee
 */
import "dotenv/config";
import {
  HEDERA_CHAIN_ID,
  TEXT,
  coinTypeForChain,
  encodeContext,
  hederaToEvm,
  parseContext,
  permissionedResolverAbi,
  readText,
  dnsEncode,
} from "@autark/ens";
import { type Hex, createPublicClient, createWalletClient, encodeFunctionData, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";

const [mode, label, payee] = process.argv.slice(2);
if (!["addr", "repoint"].includes(mode) || !label || !/^0\.0\.\d+$/.test(payee ?? "")) {
  console.log("usage: addr|repoint <label> <0.0.x>");
  process.exit(1);
}
const parent = process.env.ENS_PARENT_NAME || "autark.eth";
const resolver = process.env.ENS_RESOLVER as Hex;
const account = privateKeyToAccount(process.env.ENS_ADMIN_KEY as Hex);
const transport = http(process.env.SEPOLIA_RPC || "https://ethereum-sepolia-rpc.publicnode.com");
const pub = createPublicClient({ chain: sepolia, transport });
const wallet = createWalletClient({ chain: sepolia, transport, account });
const name = `${label}.${parent}`;

const context = parseContext((await readText(pub, name, TEXT.context)) ?? "");
if (!context) throw new Error(`${name} has no valid agent-context`);
const coinType = coinTypeForChain(HEDERA_CHAIN_ID[context.network as keyof typeof HEDERA_CHAIN_ID]);
const calls: Hex[] = [encodeFunctionData({ abi: permissionedResolverAbi, functionName: "setAddress", args: [dnsEncode(name), coinType, hederaToEvm(payee)] })];
if (mode === "repoint")
  calls.push(encodeFunctionData({ abi: permissionedResolverAbi, functionName: "setText", args: [dnsEncode(name), TEXT.context, encodeContext({ ...context, payTo: payee })] }));
const hash = await wallet.writeContract({ address: resolver, abi: permissionedResolverAbi, functionName: "multicall", args: [calls], chain: sepolia, account });
const r = await pub.waitForTransactionReceipt({ hash });
console.log(`${mode} ${name} -> ${payee}: ${r.status} https://sepolia.etherscan.io/tx/${hash}`);
