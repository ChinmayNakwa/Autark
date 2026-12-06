import { startCfoLoop } from "./cfo/engine.js";
import { startDca } from "./dca/dca.js";
import { startFirmStatusLoop } from "./firm/status.js";
import { startGovernanceLoop } from "./fleet/loop.js";
import { WORKERS_LEASE, runAsLeader } from "./leader.js";
import { startEnsWatcher } from "./registry/watcher.js";
import { startResolver } from "./x402/resolver.js";

/**
 * Loops that must run in exactly one process: the CFO and DCA move money, the governance loop, firm status and ENS watcher write to
 * chains, the resolver settles ledger rows. Per-instance loops (credibility, ENS sync, MCP checks) stay in server.ts.
 * Releases the lease on SIGTERM/SIGINT so a redeploy hands over without waiting for it to run out.
 */
export function startLeaderLoops(): () => void {
  const stop = runAsLeader(WORKERS_LEASE, {
    onLead: () => {
      startResolver();
      startEnsWatcher();
      startGovernanceLoop();
      startFirmStatusLoop();
      startCfoLoop();
      startDca();
    },
  });
  for (const sig of ["SIGTERM", "SIGINT"] as const)
    process.once(sig, () => {
      stop();
      process.exit(0);
    });
  return stop;
}
