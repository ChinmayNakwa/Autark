import { AsyncLocalStorage } from "node:async_hooks";
import type { Hex } from "viem";
import { config } from "../config.js";

/**
 * Which Warden an operation belongs to. The default is Autark's (WARDEN_ACCOUNT, owned by ENS_ADMIN_KEY, guarding the
 * fleet's resolver). A user's is their own Bloxchain account: owned by a key made for them and held encrypted, guarding
 * their firm's own resolver, with the platform's broadcaster and agent keys holding the roles on it.
 */
export interface WardenCtx {
  /** Lower-case address of the signed-in user; "" for Autark's own. */
  user: string;
  account: Hex | "";
  ownerKey: Hex | "";
  broadcasterKey: Hex | "";
  agentKey: Hex | "";
  resolver: Hex | "";
  isDefault: boolean;
}

export const defaultWardenCtx = (): WardenCtx => ({
  user: "",
  account: config.warden.account,
  ownerKey: config.ens.adminKey as Hex | "",
  broadcasterKey: config.warden.broadcasterKey,
  agentKey: config.warden.agentKey,
  resolver: config.ens.resolver as Hex | "",
  isDefault: true,
});

const storage = new AsyncLocalStorage<WardenCtx>();
export const currentWarden = (): WardenCtx => storage.getStore() ?? defaultWardenCtx();
export const withWarden = <T>(ctx: WardenCtx, fn: () => T): T => storage.run(ctx, fn);
