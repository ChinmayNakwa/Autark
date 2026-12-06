import { Hono } from "hono";
import { ASSET, ASSET_DECIMALS, ASSET_SYMBOL, config, EXPLORER_TX, NETWORK } from "./config.js";
import { requestSizeLimit } from "./http/bodyLimit.js";
import { corsPolicy, sameSiteWrites } from "./http/cors.js";
import { healthz } from "./http/health.js";
import { metrics, readyz } from "./http/ready.js";
import { apiSecurityHeaders, privateNoStore } from "./http/headers.js";
import { rateLimit } from "./http/rateLimit.js";
import { onServerError, requestIds, requestLog } from "./http/requestLog.js";
import { llmAvailable } from "./llm.js";
import { workerStatus } from "./workers.js";

/** Extra fields a module adds to /api/info (buyer address, sellers, spend cap...). */
export type InfoContributor = () => Record<string, unknown> | Promise<Record<string, unknown>>;

/**
 * The HTTP app with the middleware stack and the two endpoints every deployment has. Feature modules (registry,
 * sellers, buyer, auth, agent, mcp...) mount their routers in server.ts.
 */
export function createApp(info: InfoContributor[] = []) {
  const app = new Hono();
  app.use("*", requestIds());
  app.use("*", requestLog());
  app.use("*", apiSecurityHeaders());
  app.use("*", privateNoStore());
  app.use("*", corsPolicy());
  app.use("*", sameSiteWrites());
  app.use("*", rateLimit());
  app.use("*", requestSizeLimit());
  app.onError(onServerError);

  app.get("/healthz", healthz);
  app.get("/readyz", readyz);
  app.get("/metrics", metrics);
  app.get("/api/info", async (c) => {
    const extra = Object.assign({}, ...(await Promise.all(info.map(async (f) => f()))));
    return c.json({
      network: NETWORK,
      asset: { id: ASSET, symbol: ASSET_SYMBOL, decimals: ASSET_DECIMALS },
      explorerTx: EXPLORER_TX,
      facilitator: config.facilitatorUrl,
      publicBaseUrl: config.publicBaseUrl,
      llm: { host: config.llm.baseUrl.replace(/\/\/.*@/, "//"), model: config.llm.model, available: await llmAvailable() },
      buyerTokenRequired: Boolean(config.buyerToken),
      workers: workerStatus(),
      ...extra,
    });
  });
  return app;
}
