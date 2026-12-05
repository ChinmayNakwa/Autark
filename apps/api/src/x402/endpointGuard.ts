import { endpointBlockedReason as coreBlocked, isPrivateAddress } from "@autark/core";
import { config } from "../config.js";

export { isPrivateAddress };

const loopback = () => `http://127.0.0.1:${config.port}`;

/** The origins this server is reached at: itself, its PUBLIC_BASE_URL and the public origin in its ENS records. */
function ownOrigins(): Set<string> {
  const origins = new Set([loopback(), `http://localhost:${config.port}`]);
  for (const u of [config.publicBaseUrl, config.ensEndpointBase]) {
    try {
      if (u) origins.add(new URL(u).origin);
    } catch {
      // not a URL: nothing to add
    }
  }
  return origins;
}

/**
 * An endpoint on this server, rewritten to loopback; any other endpoint unchanged. Our own sellers are listed under
 * the public URL in ENS, but calling them through a tunnel would fail whenever the tunnel is down.
 */
export function localEndpoint(endpoint: string): string {
  try {
    const url = new URL(endpoint);
    if (!ownOrigins().has(url.origin)) return endpoint;
    return loopback() + url.pathname + url.search;
  } catch {
    return endpoint;
  }
}

/** Our own sellers on loopback: always allowed, even when private endpoints are not. Compared after normalising. */
export const ownSellersPrefix = () => `${loopback()}/sellers/`;
export function isOwnSeller(endpoint: string): boolean {
  try {
    return new URL(localEndpoint(endpoint)).href.startsWith(ownSellersPrefix());
  } catch {
    return false;
  }
}

export async function endpointBlockedReason(endpoint: string, allowPrivate = config.allowPrivateEndpoints) {
  if (isOwnSeller(endpoint)) return coreBlocked(localEndpoint(endpoint), true);
  return coreBlocked(endpoint, allowPrivate);
}
