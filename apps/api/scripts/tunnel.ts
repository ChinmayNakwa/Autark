/**
 * Puts the local API on a public URL with ngrok, so other teams' agents can hire the fleet by its ENS names.
 *
 *   npm run tunnel -w @autark/api
 *
 * Needs in apps/api/.env:
 *   NGROK_AUTHTOKEN, NGROK_DOMAIN   your free static domain, e.g. something.ngrok-free.app (same URL on every restart)
 *   ENS_ENDPOINT_BASE=https://<NGROK_DOMAIN>   the origin written into the fleet's ENS endpoint records
 * PUBLIC_BASE_URL can stay http://localhost:4021: the API calls its own sellers over loopback, so local runs keep
 * working while the tunnel is down. Then restart the API and run `npm run ens:register -w @autark/api` once.
 *
 * It refuses to open while the API would accept private endpoints from strangers (ALLOW_PRIVATE_ENDPOINTS), and
 * warns when BUYER_TOKEN is unset. The token is handed to ngrok through its environment and never printed.
 */
import { spawn } from "node:child_process";
import { config } from "../src/config.js";

const strip = (u: string) => u.replace(/^https?:\/\//, "").replace(/\/+$/, "");
const token = process.env.NGROK_AUTHTOKEN;
const domain = strip(process.env.NGROK_DOMAIN ?? "");
const port = String(config.port);
if (!token || !domain) {
  console.error("Set NGROK_AUTHTOKEN and NGROK_DOMAIN in apps/api/.env (dashboard.ngrok.com: Your Authtoken, Domains).");
  process.exit(1);
}
const publicUrl = `https://${domain}`;
if (config.allowPrivateEndpoints) {
  console.error(
    `Not opening the tunnel: the API would accept listings at private addresses and fetch them for anyone on the internet.\n` +
      `Set ENS_ENDPOINT_BASE=${publicUrl} (or ALLOW_PRIVATE_ENDPOINTS=false) in apps/api/.env and restart the API.`,
  );
  process.exit(1);
}
if (strip(config.ensEndpointBase) !== domain) {
  console.warn(`ENS_ENDPOINT_BASE is ${config.ensEndpointBase || "unset"}; set it to ${publicUrl} so the ENS records point at this tunnel.`);
}
if (!config.buyerToken) {
  console.warn("BUYER_TOKEN is unset: anyone with the URL can spend the shared buyer's HBAR through /buyer/run.");
}

console.log(`tunnel ${publicUrl} -> http://localhost:${port}`);
// Prefer --url= (current ngrok). Fall back to --domain= for older agents that reject --url.
const args = ["http", port, `--url=${publicUrl}`, "--log=stdout", "--log-format=logfmt"];
const child = spawn("ngrok", args, {
  env: { ...process.env, NGROK_AUTHTOKEN: token },
  stdio: ["ignore", "inherit", "inherit"],
});
child.on("error", (err: NodeJS.ErrnoException) => {
  console.error(err.code === "ENOENT" ? "ngrok is not installed: brew install --cask ngrok" : `could not start ngrok: ${err.message}`);
  process.exit(1);
});
child.on("exit", (code) => process.exit(code ?? 1));
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => child.kill(sig));
