import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Address, Hex } from "viem";

export type WardenState = {
  network: "sepolia";
  ownerAddress: Address;
  broadcasterAddress: Address;
  recoveryAddress: Address;
  /** Generated broadcaster key — local only, never commit. */
  broadcasterKey: Hex;
  recoveryKey: Hex;
  account?: Address;
  token?: Address;
  otherToken?: Address;
  mintedAt?: string;
};

const here = dirname(fileURLToPath(import.meta.url));
export const STATE_PATH = resolve(here, "../.warden-state.json");

export function readState(): WardenState | null {
  if (!existsSync(STATE_PATH)) return null;
  return JSON.parse(readFileSync(STATE_PATH, "utf8")) as WardenState;
}

export function writeState(state: WardenState): void {
  mkdirSync(dirname(STATE_PATH), { recursive: true });
  writeFileSync(STATE_PATH, `${JSON.stringify(state, null, 2)}\n`, "utf8");
}
