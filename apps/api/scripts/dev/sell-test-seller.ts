// Throwaway x402 seller for trying the Sell tab: a standalone FX endpoint whose 402 pays YOUR account, on the same rail
// and facilitator as the API. It registers nothing.
// Usage: npm run dev:seller -w @autark/api -- <your payout account> [port] [price]
//   payout account: a Hedera account id (0.0.x) on Hedera, a 0x address on an EVM network
// Then list http://localhost:<port>/rate in the Sell tab at the same price; the listing should show "402 matches".
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { ASSET_SYMBOL, fromUnits, NETWORK, toUnits } from "../../src/config.js";
import { paidRoute } from "../../src/x402/paidRoute.js";

export const fxSchemas = {
  inputSchema: { type: "object", properties: { from: { type: "string" }, to: { type: "string" } }, required: ["from", "to"] },
  outputSchema: {
    type: "object",
    required: ["from", "to", "rate", "date"],
    properties: { from: { type: "string" }, to: { type: "string" }, rate: { type: "number", exclusiveMinimum: 0 }, date: { type: "string" } },
  },
};

const [payTo, port = "4500", price = "0.001"] = process.argv.slice(2);
const looksRight = NETWORK.startsWith("hedera:") ? /^0\.0\.\d+$/.test(payTo ?? "") : /^0x[0-9a-fA-F]{40}$/.test(payTo ?? "");
if (!payTo || !looksRight) {
  console.error(`usage: npm run dev:seller -w @autark/api -- <your payout account ${NETWORK.startsWith("hedera:") ? "0.0.x" : "0x..."}> [port] [price]`);
  process.exit(1);
}
const units = toUnits(price);
const url = `http://localhost:${port}/rate`;
// paidRoute builds its resource URL from PUBLIC_BASE_URL; point it at this process.
process.env.PUBLIC_BASE_URL = `http://localhost:${port}`;

const app = new Hono();
app.get(
  "/rate",
  paidRoute<{ from: string; to: string }>({
    seller: "dev-test-seller",
    description: "Test FX rate (fixed 1.2345)",
    price: units,
    payTo,
    ...fxSchemas,
    handler: async ({ from, to }) => ({ from, to, rate: 1.2345, date: new Date().toISOString().slice(0, 10) }),
  }),
);
serve({ fetch: app.fetch, port: Number(port) });

console.log(`test seller running: ${url}`);
console.log(`it asks ${fromUnits(units)} ${ASSET_SYMBOL} on ${NETWORK} and pays ${payTo}\n`);
console.log("Fill the Sell tab with:");
console.log("  Name       my-matching-seller");
console.log(`  Category   data     Method GET     Price ${price}  (${units} base units)`);
console.log(`  Endpoint   ${url}`);
console.log(`  Input      ${JSON.stringify(fxSchemas.inputSchema)}`);
console.log(`  Output     ${JSON.stringify(fxSchemas.outputSchema)}`);
console.log("\nCtrl+C stops it.");
