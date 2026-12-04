/**
 * Local E2E smoke: registry + live Hedera paid call + agent wallet create via session.
 * Usage: npx tsx scripts/e2e-smoke.ts
 */
import { config as loadEnv } from "dotenv";
loadEnv({ path: "apps/api/.env" });

import { BudgetLedger } from "@autark/core";
import { createSession } from "../apps/api/src/auth/session.js";
import { ensureAgentWallet, usdcBalance } from "../apps/api/src/agents/wallet.js";
import { secretsConfigured } from "../apps/api/src/crypto/secrets.js";
import { getService, listLedger } from "../apps/api/src/registry/store.js";
import { SafePayer } from "../apps/api/src/x402/safePayer.js";

const API = process.env.PUBLIC_BASE_URL || "http://localhost:4021";

async function http(path: string, init?: RequestInit) {
  const res = await fetch(`${API}${path}`, init);
  const body = await res.json().catch(() => null);
  return { status: res.status, body };
}

async function main() {
  console.log("\n--- secrets ---");
  console.log("SECRETS_KEY configured:", secretsConfigured());

  console.log("\n--- http health / info / registry ---");
  console.log("healthz", await http("/healthz"));
  const info = await http("/api/info");
  console.log("info", {
    network: info.body?.network,
    asset: info.body?.asset,
    buyer: info.body?.buyer,
    sellers: info.body?.sellers?.length,
  });
  const reg = await http("/registry/services");
  console.log("services", reg.body?.services?.length);

  console.log("\n--- agent wallet (simulated signed-in user) ---");
  const user = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const { token } = createSession(user);
  try {
    const address = ensureAgentWallet(user);
    const bal = await usdcBalance(address);
    console.log("created agent wallet", { user, address, balance: bal.toString() });
  } catch (err: any) {
    console.error("agent wallet FAILED:", err.message);
  }
  const viaHttp = await http("/agent", { headers: { Cookie: `autark_session=${token}` } });
  console.log("GET /agent", { status: viaHttp.status, address: viaHttp.body?.address, error: viaHttp.body?.error, balance: viaHttp.body?.balanceUsdc });

  console.log("\n--- live paid call: fx-rates ---");
  const svc = getService("fx-rates");
  if (!svc) throw new Error("fx-rates missing from registry DB — is the API running and seeded?");
  if (!process.env.BUYER_PRIVATE_KEY) throw new Error("BUYER_PRIVATE_KEY missing");
  const payer = new SafePayer(process.env.BUYER_PRIVATE_KEY as `0x${string}`);
  console.log("buyer", payer.address, "->", svc.endpoint, "price", svc.price);
  const result = await payer.call(svc, { from: "USD", to: "INR" }, {
    budget: new BudgetLedger(50_000_000n),
    runId: `e2e-${Date.now()}`,
    timeoutMs: 90_000,
  });
  console.log("call result", {
    ok: result.ok,
    status: result.status,
    paid: result.paid,
    txHash: result.txHash,
    reason: result.reason,
    data: result.data,
  });
  const ledger = listLedger({ limit: 3 });
  console.log("recent ledger", ledger.map((e: any) => ({ id: e.id, service: e.service_id, status: e.status, paid: e.paid, tx: e.tx_hash })));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
