// Paid MCP tools demo: an off-the-shelf MCP client with x402 payments (@x402/mcp) talks to Autark's /mcp.
// Usage: npm run mcp:demo -w @autark/api [-- --free]   (--free: list tools and call the free ones only; nothing is paid)
// Without --free it buys one city_info call from the shared demo buyer (BUYER_ACCOUNT_ID + BUYER_PRIVATE_KEY on Hedera).
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { SchemeNetworkClient } from "@x402/core/types";
import { createx402MCPClient } from "@x402/mcp";
import { ASSET_SYMBOL, config, EXPLORER_TX, fromUnits, NETWORK } from "../src/config.js";
import { BASE } from "./lib.js";

/** The x402 client scheme for the configured rail, and the payer it signs as. */
async function payerScheme(): Promise<{ payer: string; client: SchemeNetworkClient }> {
  if (!config.buyerPrivateKey) throw new Error("BUYER_PRIVATE_KEY is not set");
  if (NETWORK.startsWith("hedera:")) {
    if (!config.buyerAccountId) throw new Error("BUYER_ACCOUNT_ID is not set (the Hedera account the key belongs to)");
    const { createClientHederaSigner, ExactHederaScheme, PrivateKey } = await import("@x402/hedera");
    const key = PrivateKey.fromStringECDSA(config.buyerPrivateKey.replace(/^0x/, ""));
    return { payer: config.buyerAccountId, client: new ExactHederaScheme(createClientHederaSigner(config.buyerAccountId, key)) };
  }
  const [{ ExactEvmScheme }, { privateKeyToAccount }] = await Promise.all([import("@x402/evm/exact/client"), import("viem/accounts")]);
  const account = privateKeyToAccount(config.buyerPrivateKey);
  return { payer: account.address, client: new ExactEvmScheme(account) };
}

const free = process.argv.includes("--free");
const listed = new Map<string, { price: string; payTo: string }>();
const sameAccount = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const { payer, client: scheme } = free ? { payer: "(none)", client: undefined } : await payerScheme();

const client = createx402MCPClient({
  name: "autark-mcp-demo",
  version: "1.0.0",
  schemes: scheme ? [{ network: NETWORK, client: scheme }] : [],
  // Same rule as Scout: pay only what the registry lists, to the listed payTo, never more.
  policies: [
    (_v, reqs) =>
      reqs.filter((r) => {
        const l = [...listed.values()].find((x) => sameAccount(x.payTo, r.payTo));
        return l !== undefined && BigInt(r.amount) <= BigInt(l.price);
      }),
  ],
  onPaymentRequested: ({ toolName, paymentRequired }) => {
    const a = paymentRequired.accepts[0];
    console.log(`  402 for ${toolName}: ${fromUnits(a.amount)} ${ASSET_SYMBOL} to ${a.payTo}; paying from ${payer}`);
    return true;
  },
});

await client.connect(new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`)));
const { tools } = await client.listTools();
console.log(`MCP server ${BASE}/mcp: ${tools.length} tools`);
for (const t of tools) console.log(`  - ${t.name}: ${(t.description ?? "").slice(0, 90)}`);

const first = (r: { content: any[] }) => JSON.parse(r.content[0].text);
const services = first(await client.callTool("list_services", {})).services as any[];
const registry = (await (await fetch(`${BASE}/registry/services`)).json()) as { services: { id: string; price: string; payTo: string }[] };
for (const s of registry.services) listed.set(s.id, { price: s.price, payTo: s.payTo });
console.log(
  `\nlist_services (free): ${services.length} services, top: ${services
    .slice(0, 3)
    .map((s) => `${s.id} ${s.price_display} ${s.asset}`)
    .join(", ")}`,
);

if (free) {
  console.log("\n--free: no paid call made.");
} else {
  console.log("\ncity_info (paid):");
  const r = await client.callTool("city_info", { name: "Tokyo" });
  if (r.isError) {
    console.log(`  error, not charged: ${r.content[0]?.text}`);
    process.exitCode = 1;
  } else {
    const city = first(r);
    const tx = r.paymentResponse?.transaction ?? "";
    console.log(`  ${city.city}, ${city.country}: ${city.temperature_c}°C, ${city.conditions}; currency ${city.currency}`);
    console.log(`  paid: ${r.paymentMade}, tx ${tx || "?"}${EXPLORER_TX && tx ? `  ${EXPLORER_TX}${tx}` : ""}`);
  }
}
await client.close();
