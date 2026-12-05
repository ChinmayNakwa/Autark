/**
 * The CFO demo, live on Hedera testnet, through the running API (so defi-pulse is paid over x402 and every decision
 * lands in the API's log and on HCS). Needs the API up and ADMIN_TOKEN in apps/api/.env.
 *
 *   1. propose an 8 HBAR stake           → refused (per-move limit, and the yield does not cover the fees)
 *   2. propose a 3 HBAR stake            → waits for a human (above the approval line), then approved and executed
 *   3. drill: SAUCE pool pushed 25%      → circuit breaker: the CFO leaves xSAUCE without waiting for anyone
 *   4. propose a 0.5 HBAR desk top-up    → executed, and recorded on the desk's own HCS books
 *
 * Step 2 needs CFO_REQUIRE_BREAK_EVEN=0 on the API: at testnet's ~1.7% APY a 3 HBAR stake can never earn back
 * ~5 HBAR of round-trip fees, so with the guard on the CFO (correctly) refuses it. Steps 3–4 need CFO_COOLDOWN_MIN=0,
 * or a wait between moves. Costs about 5–6 testnet HBAR in network fees.
 *
 *   npx tsx scripts/dev/cfo-drill.ts
 */
import "dotenv/config";

const API = process.env.PUBLIC_BASE_URL || "http://localhost:4021";
const token = process.env.ADMIN_TOKEN;
if (!token) throw new Error("ADMIN_TOKEN is not set in apps/api/.env");

async function post(path: string, body: unknown = {}) {
  const res = await fetch(`${API}${path}`, { method: "POST", headers: { "content-type": "application/json", "x-admin-token": token! }, body: JSON.stringify(body) });
  const j = (await res.json()) as any;
  if (!res.ok) throw new Error(`${path}: ${res.status} ${j.error ?? ""}`);
  return j;
}

function show(label: string, d: any) {
  console.log(`\n${label}\n  #${d.id} ${d.source} → ${JSON.stringify(d.action)}  [${d.status}]`);
  console.log(`  reason: ${d.reason}`);
  for (const r of d.verdict?.reasons ?? []) console.log(`  guardrail: ${r}`);
  if (d.error) console.log(`  error: ${d.error}`);
  for (const s of d.steps ?? []) console.log(`  tx: ${s.step} ${s.url}`);
  if (d.inputs?.data?.explorer) console.log(`  data bought: ${d.inputs.data.explorer}`);
  if (d.hcs_tx_id) console.log(`  audit on HCS: seq ${d.hcs_sequence} (${d.hcs_tx_id})`);
}

show("1. too-large stake", await post("/registry/cfo/propose", { action: "stake", amount_hbar: 8, reason: "drill: too large" }));

const pending = await post("/registry/cfo/propose", { action: "stake", amount_hbar: 3, reason: "drill: park idle reserve" });
show("2a. stake above the approval line", pending);
if (pending.status === "pending") show("2b. approved by a human", await post(`/registry/cfo/decisions/${pending.id}/approve`, { by: "drill-operator" }));

show("3. circuit-breaker drill", await post("/registry/cfo/drill", { kind: "sauce_pool_skew" }));

show("4. desk top-up", await post("/registry/cfo/propose", { action: "top_up", agent: "brief.autark.eth", amount_hbar: 0.5, reason: "drill: top up the desk" }));
