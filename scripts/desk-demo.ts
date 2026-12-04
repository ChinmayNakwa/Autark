import { config as loadEnv } from "dotenv";
loadEnv({ path: "apps/api/.env" });

import { BudgetLedger } from "@autark/core";
import { SafePayer } from "../apps/api/src/x402/safePayer.js";
import type { Service } from "../apps/api/src/registry/store.js";

const API = process.env.PUBLIC_BASE_URL || "http://localhost:4021";

const reg = await fetch(`${API}/registry/services`).then((r) => r.json());
const listed = (reg.services as Service[]).find((s) => s.id === "travel-brief");
if (!listed) throw new Error("travel-brief not on live registry");
console.log("desk", { id: listed.id, price: listed.price, payTo: listed.payTo, endpoint: listed.endpoint });

const payer = new SafePayer(process.env.BUYER_PRIVATE_KEY as `0x${string}`);
const result = await payer.call(
  listed,
  { city: "Tokyo", amount: 100, from: "GBP", hindi: false },
  { budget: new BudgetLedger(50_000_000n), runId: `desk-demo-${Date.now()}`, timeoutMs: 120_000 },
);

console.log(
  JSON.stringify(
    {
      ok: result.ok,
      status: result.status,
      paid: result.paid?.toString(),
      txHash: result.txHash,
      reason: result.reason,
      hired: (result.data as any)?.hired,
      cost_units: (result.data as any)?.cost_units,
      city: (result.data as any)?.city,
    },
    null,
    2,
  ),
);

const sales = await fetch(`${API}/registry/sales`).then((r) => r.json());
const desk = (sales.sales as any[]).filter((s) => s.seller === "travel-brief");
console.log(
  "travel-brief sales on API",
  desk.map((s) => ({ status: s.status, amount: s.amount, tx: s.tx_hash })),
);
