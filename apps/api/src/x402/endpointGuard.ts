import { endpointBlockedReason as coreBlocked, isPrivateAddress } from "@autark/core";
import { config } from "../config.js";

export { isPrivateAddress };

export function endpointBlockedReason(endpoint: string, allowPrivate = config.allowPrivateEndpoints) {
  return coreBlocked(endpoint, allowPrivate);
}
