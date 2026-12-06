import { ownerOfEthName } from "@autark/ens";
import { createPublicClient, http } from "viem";
import { sepolia } from "viem/chains";
import { config } from "../config.js";
import { log } from "../log.js";
import { workerTick } from "../workers.js";

/**
 * The wallet that owns the fleet's ENS name (ENS_PARENT_NAME on Sepolia), read from the ENSv2 registry. It is the fleet's
 * owner on the web: nothing is listed in the env, and moving the name to another wallet moves the rights with it.
 * The check that uses it is synchronous, so the owner is kept in memory and refreshed in the background.
 */

const REFRESH_MS = 5 * 60_000;
/** After this long without a successful read the owner is forgotten, so rights never outlive what the chain last said. */
const MAX_AGE_MS = 30 * 60_000;

let known: { owner: string; readAt: number } | null = null;
let client: ReturnType<typeof createPublicClient> | null = null;
let timer: NodeJS.Timeout | null = null;
let refreshing: Promise<void> | null = null;

/** Whether the owner can be read at all: a parent name and an RPC are set. */
export const ensOwnerReadable = () => Boolean(config.ens.parent && config.ens.rpc);

/** The owner's address in lower case, or null when it is unknown, stale, or the name is expired or unregistered. */
export function ensOwner(now = Date.now()): string | null {
  if (!known || now - known.readAt > MAX_AGE_MS) return null;
  return known.owner;
}

/** Reads the owner from the chain now. A failed read keeps the last answer until it is too old; it never invents one. */
export function refreshEnsOwner(): Promise<void> {
  if (!ensOwnerReadable()) return Promise.resolve();
  refreshing ??= (async () => {
    try {
      client ??= createPublicClient({ chain: sepolia, transport: http(config.ens.rpc, { timeout: 15_000 }) });
      const found = await ownerOfEthName(client, config.ens.parent);
      const next = found?.owner.toLowerCase() ?? null;
      if (next !== (known?.owner ?? null)) log("info", "ens: fleet owner", { name: config.ens.parent, owner: next });
      known = next ? { owner: next, readAt: Date.now() } : null;
      workerTick("ens-owner");
    } catch (err: any) {
      workerTick("ens-owner", false);
      log("warn", "ens: could not read the fleet owner", { error: String(err?.message ?? err).slice(0, 200) });
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

/** Keeps the owner fresh while ENS is configured. */
export function startEnsOwnerSync(intervalMs = REFRESH_MS) {
  if (timer || !ensOwnerReadable()) return;
  timer = setInterval(() => void refreshEnsOwner(), intervalMs);
  timer.unref();
  void refreshEnsOwner();
}

/** Tests only: set what the chain would say. */
export function setEnsOwnerForTest(owner: string | null) {
  known = owner ? { owner: owner.toLowerCase(), readAt: Date.now() } : null;
}
