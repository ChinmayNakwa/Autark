/**
 * Master live E2E for prize demos: health → desk earn/spend → books/HCS → ENS resolve → CFO.
 * Soft-skips public hire / watcher writes when ENS_ENDPOINT_BASE or ENS_ADMIN_KEY is missing.
 *
 *   npm run e2e:prize
 * Prefers PUBLIC_BASE_URL; default http://localhost:4021. API must already be running.
 */
import { config as loadEnv } from "dotenv";
loadEnv({ path: "apps/api/.env" });

import { BudgetLedger } from "@autark/core";
import { resolveAgent } from "@autark/ens";
import { SafePayer } from "../apps/api/src/x402/safePayer.js";
import type { Service } from "../apps/api/src/registry/store.js";
import { createPublicClient, http } from "viem";
import { sepolia } from "viem/chains";

const API = (process.env.PUBLIC_BASE_URL || "http://localhost:4021").replace(/\/$/, "");
const EXPLORER = "https://hashscan.io/testnet/transaction/";

let failed = 0;
let skipped = 0;

function ok(label: string, detail?: unknown) {
  console.log(`PASS  ${label}`, detail ?? "");
}
function fail(label: string, err: unknown) {
  failed++;
  console.error(`FAIL  ${label}:`, err instanceof Error ? err.message : err);
}
function skip(label: string, why: string) {
  skipped++;
  console.log(`SKIP  ${label} — ${why}`);
}

async function httpJson(path: string) {
  const res = await fetch(`${API}${path}`);
  const body = await res.json().catch(() => null);
  return { status: res.status, body };
}

async function stepHealth() {
  const hz = await httpJson("/healthz");
  if (hz.status !== 200) throw new Error(`healthz ${hz.status}`);
  const info = await httpJson("/api/info");
  if (info.status !== 200) throw new Error(`info ${info.status}`);
  const sellers: any[] = info.body?.sellers ?? [];
  const desk = sellers.find((s) => s.id === "travel-brief");
  if (!desk) throw new Error("travel-brief not listed in /api/info sellers");
  if (info.body?.network !== "hedera:testnet" && !String(info.body?.network ?? "").startsWith("hedera:")) {
    throw new Error(`unexpected network ${info.body?.network}`);
  }
  ok("health + info", { network: info.body.network, asset: info.body.asset, sellers: sellers.length, desk: desk.payTo });
}

async function stepDeskJob() {
  const reg = await httpJson("/registry/services");
  const listed = (reg.body?.services as Service[] | undefined)?.find((s) => s.id === "travel-brief");
  if (!listed) throw new Error("travel-brief missing from /registry/services");
  if (!process.env.BUYER_PRIVATE_KEY) throw new Error("BUYER_PRIVATE_KEY missing");

  const before = await httpJson("/registry/desk/books");
  const jobsBefore = Number(before.body?.jobsSold ?? 0);

  const payer = new SafePayer(process.env.BUYER_PRIVATE_KEY as `0x${string}`);
  const result = await payer.call(
    listed,
    { city: "Tokyo", amount: 100, from: "GBP", hindi: false },
    { budget: new BudgetLedger(50_000_000n), runId: `e2e-prize-${Date.now()}`, timeoutMs: 120_000 },
  );
  if (!result.ok) throw new Error(`desk job not paid: ${result.status} ${result.reason ?? ""}`);
  const hired = (result.data as any)?.hired ?? [];
  if (!hired.length) throw new Error("desk returned no hired suppliers");

  ok("desk earn + spend", {
    paid: result.paid?.toString(),
    tx: result.txHash,
    explorer: result.txHash ? EXPLORER + result.txHash : null,
    hired: hired.map((h: any) => ({ service: h.service, paid: h.paid, tx: h.tx_hash })),
    cost_units: (result.data as any)?.cost_units,
    jobsBefore,
  });
  return { jobsBefore };
}

async function stepBooks(jobsBefore: number) {
  const { status, body } = await httpJson("/registry/desk/books");
  if (status !== 200) throw new Error(`books ${status}`);
  if (body?.agent !== "desk.autark.eth") throw new Error(`expected agent desk.autark.eth, got ${body?.agent}`);
  const jobs = Number(body.jobsSold ?? 0);
  if (jobs <= jobsBefore) throw new Error(`jobsSold did not increase (${jobsBefore} → ${jobs})`);
  const revenue = BigInt(body.revenueUnits ?? "0");
  const cogs = BigInt(body.cogsUnits ?? "0");
  if (revenue <= 0n) throw new Error("revenueUnits is 0");
  if (cogs <= 0n) throw new Error("cogsUnits is 0");
  const topic = body.hcsTopic as string | null;
  const events: any[] = body.events ?? [];
  if (topic) {
    const withHcs = events.filter((e) => e.hcs_tx_id);
    if (!withHcs.length) throw new Error(`HCS topic ${topic} set but no desk_events with hcs_tx_id`);
    ok("desk books + HCS", {
      agent: body.agent,
      jobs,
      revenue: body.revenueDisplay,
      cogs: body.cogsDisplay,
      margin: body.marginDisplay,
      topic,
      hcsExplorer: body.hcsExplorer,
      lastEvent: withHcs[0],
    });
  } else {
    skip("HCS publish check", "HCS_LEDGER_TOPIC unset");
    ok("desk books (local events only)", { agent: body.agent, jobs, revenue: body.revenueDisplay, cogs: body.cogsDisplay });
  }
}

async function stepEns() {
  const rpc = process.env.SEPOLIA_RPC;
  const parent = process.env.ENS_PARENT_NAME;
  if (!rpc || !parent) {
    skip("ENS resolve", "SEPOLIA_RPC or ENS_PARENT_NAME unset");
    return;
  }
  const pub = createPublicClient({ chain: sepolia, transport: http(rpc) });
  for (const name of ["desk.autark.eth", "fx.autark.eth"]) {
    const a = await resolveAgent(pub, name);
    ok(`ENS ${name}`, {
      status: a.status,
      endpoint: a.endpoint,
      payTo: a.payTo,
      problems: a.problems,
    });
    if (a.problems.length && name === "desk.autark.eth" && a.status !== "active") {
      // replaced-by or paused is informative; don't fail prize path on replaced-by alone
      console.log(`  note: ${name} problems=${a.problems.join("; ")}`);
    }
  }
}

async function stepCfo() {
  const { status, body } = await httpJson("/registry/cfo");
  if (status === 503) {
    skip("CFO overview", body?.error ?? "CFO not configured");
    return;
  }
  if (status !== 200) throw new Error(`cfo ${status}: ${body?.error ?? JSON.stringify(body).slice(0, 200)}`);
  ok("CFO overview", {
    agent: body.agent,
    accountId: body.accountId,
    auto: body.auto,
    auditTopic: body.auditTopic,
  });
}

async function stepPublicHire() {
  const base = (process.env.ENS_ENDPOINT_BASE || "").trim();
  if (!base || /localhost|127\.0\.0\.1/.test(base)) {
    skip("public hire-by-name", "ENS_ENDPOINT_BASE not a public URL");
    return;
  }
  // Invoke the same flow as hire-by-name without spawning npm (keeps one process).
  const { resolveAgent: resolve } = await import("@autark/ens");
  const { SafePayer: RailPayer } = await import("@autark/rail-hedera");
  const pub = createPublicClient({
    chain: sepolia,
    transport: http(process.env.SEPOLIA_RPC || "https://ethereum-sepolia-rpc.publicnode.com"),
  });
  const name = "desk.autark.eth";
  const agent = await resolve(pub, name);
  if (agent.problems.length) throw new Error(`not hiring: ${agent.problems.join("; ")}`);
  if (agent.status !== "active") throw new Error(`not hiring: status ${agent.status}`);
  const ctx = agent.context;
  if (!ctx || !agent.endpoint || !agent.payTo) throw new Error("incomplete ENS records");
  if (!process.env.BUYER_ACCOUNT_ID || !process.env.BUYER_PRIVATE_KEY) throw new Error("buyer env missing");
  const payer = new RailPayer({
    accountId: process.env.BUYER_ACCOUNT_ID,
    privateKey: process.env.BUYER_PRIVATE_KEY,
    network: "hedera:testnet",
    asset: ctx.asset,
    explorerBase: EXPLORER,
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
    { city: "Tokyo", amount: 100, from: "GBP" },
    { budget: new BudgetLedger(BigInt(ctx.price)), runId: `e2e-hire-${Date.now()}`, timeoutMs: 120_000 },
  );
  if (!result.ok) throw new Error(`hire failed: ${result.status} ${result.reason}`);
  ok("public hire-by-name", { paid: result.paid?.toString(), tx: result.txHash, endpoint: agent.endpoint });
}

async function main() {
  console.log(`\n=== e2e-prize against ${API} ===\n`);
  try {
    await stepHealth();
  } catch (e) {
    fail("health + info", e);
    console.error("\nAPI not reachable — start with: npm run dev");
    process.exit(1);
  }

  let jobsBefore = 0;
  try {
    const r = await stepDeskJob();
    jobsBefore = r.jobsBefore;
  } catch (e) {
    fail("desk earn + spend", e);
  }

  try {
    await stepBooks(jobsBefore);
  } catch (e) {
    fail("desk books + HCS", e);
  }

  try {
    await stepEns();
  } catch (e) {
    fail("ENS resolve", e);
  }

  try {
    await stepCfo();
  } catch (e) {
    fail("CFO overview", e);
  }

  try {
    await stepPublicHire();
  } catch (e) {
    fail("public hire-by-name", e);
  }

  console.log(`\n=== done: ${failed} failed, ${skipped} skipped ===\n`);
  if (failed) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
