import { serve } from "@hono/node-server";
import { createApp } from "./app.js";
import { config } from "./config.js";

const app = createApp([
  // Modules add their /api/info fields here (buyer address, active sellers, spend cap).
]);

// Feature routers mount here as they are ported:
//   app.route("/registry", registry);   // Manasi: registry
//   app.route("/sellers", sellers);     // Manasi: built-in sellers (x402 paid routes on Hedera)
//   app.route("/agent", agent);         // Manasi: per-user agent accounts
//   app.route("/auth", auth);           // Chinmay: sign-in
//   app.route("/buyer", buyer);         // Chinmay: Scout
//   app.route("/mcp", mcp);             // Chinmay: paid MCP endpoint

serve({ fetch: app.fetch, port: config.port }, () => {
  console.log(`Autark API on http://localhost:${config.port}  (public: ${config.publicBaseUrl})`);
});
