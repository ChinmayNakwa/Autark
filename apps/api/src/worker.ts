import { assertConfig } from "./configCheck.js";
import { startLeaderLoops } from "./background.js";
import { log } from "./log.js";

// Entry point for the background loops on their own: `npm run worker -w @autark/api` (run the web server with RUN_WORKERS=off).
// It serves no HTTP. Several copies are safe: only the one holding the lease runs the loops, the others stand by.
assertConfig();
log("info", "worker: starting");
startLeaderLoops();
