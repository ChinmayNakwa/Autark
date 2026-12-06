import { serve } from "@hono/node-server";
import { agent } from "./agents/routes.js";
import { createApp } from "./app.js";
import { auth } from "./auth/routes.js";
import { buyer } from "./buyer/routes.js";
import { getPayer, markInterruptedRuns } from "./buyer/scout.js";
import { config } from "./config.js";
import { buyerAddress, infoContributors } from "./info.js";
import { mcp } from "./mcp/server.js";
import { startMcpChecks } from "./mcpseller/health.js";
import { startCredibilityRefresh } from "./registry/credibility.js";
import { verifyBuiltIns } from "./registry/probe.js";
import { registry } from "./registry/routes.js";
import { activeSellerDefs, buildSellers, seedRegistry } from "./sellers/index.js";
import { startSellerProcesses } from "./sellers/supervisor.js";
import { startResolver } from "./x402/resolver.js";
import { startEnsOwnerSync } from "./auth/ensOwner.js";
import { startFirmStatusLoop } from "./firm/status.js";
import { startEnsSync } from "./registry/ens.js";
import { startEnsWatcher } from "./registry/watcher.js";
import { startGovernanceLoop } from "./fleet/loop.js";
import { getResourceServer } from "./x402/resourceServer.js";
import { cfoRoutes } from "./cfo/routes.js";
import { startCfoLoop } from "./cfo/engine.js";
import { startDca } from "./dca/dca.js";

// SELLER_PROCESSES=on: each seller runs as its own process and this server forwards /sellers/<id>/... to it.
const remote = config.sellerProcesses
  ? await startSellerProcesses(
      activeSellerDefs()
        .filter((d) => !d.inProcess)
        .map((d) => d.id),
    )
  : new Map<string, number>();
const { app: sellers, active } = buildSellers(remote);

const app = createApp(infoContributors(active));
app.route("/auth", auth);
app.route("/agent", agent);
app.route("/registry", registry);
app.route("/sellers", sellers);
app.route("/buyer", buyer);
app.route("/mcp", mcp);
// Under /registry like the desk's books, so the web app's existing proxy rule reaches it and /cfo stays a page.
app.route("/registry/cfo", cfoRoutes);

seedRegistry(active);
markInterruptedRuns();
startResolver();
startEnsSync();
startEnsOwnerSync();
startFirmStatusLoop();
startEnsWatcher();
startGovernanceLoop();
startMcpChecks();
startCfoLoop();
startDca();

serve({ fetch: app.fetch, port: config.port }, () => {
  console.log(`Autark API on http://localhost:${config.port}  (public: ${config.publicBaseUrl})`);
  console.log(`  registry   ${config.publicBaseUrl}/registry/services`);
  console.log(`  mcp        ${config.publicBaseUrl}/mcp  (paid MCP tools over x402)`);
  if (remote.size)
    console.log(`  sellers    ${remote.size} separate processes on 127.0.0.1:${config.sellerBasePort}-${config.sellerBasePort + remote.size - 1}`);
  for (const s of active) console.log(`  seller     ${config.publicBaseUrl}/sellers/${s.id}${s.path}${s.adversarial ? "  (demo bad actor)" : ""}`);
  const buyerAddr = buyerAddress();
  if (buyerAddr) console.log(`  buyer      ${buyerAddr}`);
  else {
    try {
      getPayer();
    } catch (err: any) {
      console.warn(`  buyer      not configured: ${err.message}`);
    }
  }
  verifyBuiltIns()
    .then(() => console.log("  registry   built-in listings probed"))
    .catch((err) => console.error(`  registry   probing built-ins failed: ${err.message}`))
    .finally(() => startCredibilityRefresh());
});

getResourceServer()
  .then(() => console.log(`  facilitator ${config.facilitatorUrl} ready`))
  .catch((err) => console.error(`  facilitator init failed: ${err.message}`));
