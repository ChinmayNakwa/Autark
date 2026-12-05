/**
 * Hires a fleet agent the way an outside agent would: by its ENS name alone. Resolves the name on Sepolia, refuses if
 * its records disagree or it is not active, then pays the endpoint the name points at (the public URL) over x402.
 * Nothing goes through this server's own registry or loopback, so a success proves the public URL works end to end.
 *
 *   npm run hire -w @autark/api -- desk.autark.eth '{"city":"Tokyo","amount":100,"from":"GBP"}'
 *
 * Pays from BUYER_ACCOUNT_ID / BUYER_PRIVATE_KEY in apps/api/.env (never printed); spends at most the name's own price.
 */
import "dotenv/config";
import { BudgetLedger } from "@autark/core";
import { resolveAgent } from "@autark/ens";
import { SafePayer } from "@autark/rail-hedera";
import { createPublicClient, http } from "viem";
import { sepolia } from "viem/chains";

const [name, rawInput = "{}"] = process.argv.slice(2);
if (!name) throw new Error("usage: hire-by-name <name.autark.eth> '<json input>'");
const input = JSON.parse(rawInput) as Record<string, unknown>;
const accountId = process.env.BUYER_ACCOUNT_ID;
const privateKey = process.env.BUYER_PRIVATE_KEY;
if (!accountId || !privateKey) throw new Error("set BUYER_ACCOUNT_ID and BUYER_PRIVATE_KEY in apps/api/.env");

const pub = createPublicClient({ chain: sepolia, transport: http(process.env.SEPOLIA_RPC || "https://ethereum-sepolia-rpc.publicnode.com") });
const agent = await resolveAgent(pub, name);
const ctx = agent.context;
console.log(`${agent.name}: status ${agent.status}, endpoint ${agent.endpoint}, pays ${agent.payTo}, price ${ctx?.price} (base units)`);
if (agent.problems.length) throw new Error(`not hiring ${name}: ${agent.problems.join("; ")}`);
if (agent.status !== "active") throw new Error(`not hiring ${name}: status is ${agent.status}`);
if (!ctx || !agent.endpoint || !agent.payTo) throw new Error(`${name} has no agent-context, endpoint or payee`);

const payer = new SafePayer({
  accountId,
  privateKey,
  network: ctx.network?.startsWith("hedera:mainnet") ? "hedera:mainnet" : "hedera:testnet",
  asset: ctx.asset,
  explorerBase: "https://hashscan.io/testnet/transaction/",
  mirrorUrl: process.env.HEDERA_MIRROR_URL || "https://testnet.mirrornode.hedera.com/api/v1",
});
const result = await payer.call(
  {
    id: ctx.id,
    name: ctx.name,
    endpoint: agent.endpoint,
    method: ctx.method,
    price: ctx.price,
    payTo: agent.payTo,
    network: ctx.network,
    asset: ctx.asset,
    inputSchema: ctx.inputSchema ?? {},
    outputSchema: ctx.outputSchema ?? {},
  },
  input,
  { budget: new BudgetLedger(BigInt(ctx.price)), runId: `hire-by-name-${Date.now()}`, timeoutMs: 120_000 },
);
console.log(
  JSON.stringify({ ok: result.ok, status: result.status, paid: result.paid?.toString(), txHash: result.txHash, explorer: result.explorerUrl, reason: result.reason, data: result.data }, null, 2),
);
if (!result.ok) process.exit(1);
