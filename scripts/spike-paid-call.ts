/**
 * M2 live spike: spin up a tiny paid seller, buy once from the buyer account via Blocky402.
 * Prints the HashScan link on success.
 *
 * Usage: pnpm spike:paid
 */
import { serve } from "@hono/node-server";
import { BudgetLedger } from "@autark/core";
import { paidRoute, SafePayer, type PaidService } from "@autark/rail-hedera";
import { Hono } from "hono";
import "dotenv/config";

const PORT = Number(process.env.SPIKE_PORT ?? 4099);
const PRICE = 100_000n; // 0.001 HBAR
const asset = process.env.PAYMENT_ASSET ?? "0.0.0";
const network = "hedera:testnet" as const;

const buyerId = process.env.BUYER_ACCOUNT_ID;
const buyerKey = process.env.BUYER_KEY;
const fxId = process.env.FX_ACCOUNT_ID;
const fxKey = process.env.FX_KEY;

if (!buyerId || !buyerKey || !fxId || !fxKey) {
  console.error("Missing BUYER_* or FX_* in .env — run pnpm accounts:new first");
  process.exit(1);
}

const baseUrl = `http://127.0.0.1:${PORT}`;
process.env.PUBLIC_BASE_URL = baseUrl;
process.env.ALLOW_PRIVATE_ENDPOINTS = "true";

const sales: unknown[] = [];
const app = new Hono();

app.get(
  "/sellers/fx",
  paidRoute({
    seller: "fx-pulse",
    description: "Autark spike FX quote",
    price: PRICE,
    payTo: fxId,
    network,
    asset,
    publicBaseUrl: baseUrl,
    inputSchema: {
      type: "object",
      properties: { pair: { type: "string" } },
    },
    outputSchema: {
      type: "object",
      required: ["pair", "rate"],
      properties: { pair: { type: "string" }, rate: { type: "number" } },
      additionalProperties: false,
    },
    onSale: (s) => sales.push(s),
    handler: async (input) => {
      const pair = typeof (input as { pair?: string }).pair === "string" ? (input as { pair: string }).pair : "USD/INR";
      return { pair, rate: 83.25 };
    },
  }),
);

const server = serve({ fetch: app.fetch, port: PORT });
console.log(`spike seller listening on ${baseUrl}/sellers/fx`);
console.log(`buyer=${buyerId}  payTo(fx)=${fxId}  price=${PRICE} tinybars (${asset})`);

const service: PaidService = {
  id: "fx-pulse",
  name: "fx-pulse",
  endpoint: `${baseUrl}/sellers/fx?pair=USD%2FINR`,
  method: "GET",
  price: PRICE.toString(),
  payTo: fxId,
  network,
  asset,
  inputSchema: { type: "object", properties: { pair: { type: "string" } } },
  outputSchema: {
    type: "object",
    required: ["pair", "rate"],
    properties: { pair: { type: "string" }, rate: { type: "number" } },
    additionalProperties: false,
  },
};

const ledger: unknown[] = [];
const payer = new SafePayer({
  accountId: buyerId,
  privateKey: buyerKey,
  network,
  asset,
  allowPrivateEndpoints: true,
  onLedger: (row) => {
    ledger.push(row);
    return { id: ledger.length };
  },
});

try {
  // Give the listener a moment.
  await new Promise((r) => setTimeout(r, 300));
  const result = await payer.call(service, { pair: "USD/INR" }, { budget: new BudgetLedger(1_000_000n) });
  console.log("\nResult:", {
    status: result.status,
    ok: result.ok,
    paid: result.paid.toString(),
    asked: result.asked?.toString(),
    txHash: result.txHash,
    explorerUrl: result.explorerUrl,
    reason: result.reason,
    data: result.data,
  });
  console.log("Sales:", sales);
  if (!result.ok) process.exitCode = 1;
} catch (err) {
  console.error("Spike failed:", err);
  process.exitCode = 1;
} finally {
  server.close();
}
