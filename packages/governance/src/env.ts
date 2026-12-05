import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Hex } from "viem";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

/** Load apps/api/.env (and optional local .env) without depending on dotenv. */
export function loadEnvFiles(): void {
  const files = [
    resolve(repoRoot, "apps/api/.env"),
    resolve(repoRoot, "packages/governance/.env"),
    resolve(repoRoot, ".env"),
  ];
  for (const p of files) {
    if (!existsSync(p)) continue;
    for (const line of readFileSync(p, "utf8").split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq < 1) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      if (process.env[key] === undefined) process.env[key] = val;
    }
  }
}

export function requireHexKey(name: string): Hex {
  const raw = process.env[name]?.trim();
  if (!raw) {
    throw new Error(
      `${name} is missing. In apps/api/.env set:\n  ${name}=0x<private key for 0xb6fad021D9F17AEE064e11bE61834ed8Ab20F6cC>\nNever commit it. MetaMask → Account details → Show private key.`,
    );
  }
  const key = (raw.startsWith("0x") ? raw : `0x${raw}`) as Hex;
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) throw new Error(`${name} must be a 32-byte hex private key`);
  return key;
}

export function rpcUrl(): string {
  return (
    process.env.SEPOLIA_RPC?.trim() ||
    process.env.RPC_URL?.trim() ||
    "https://ethereum-sepolia-rpc.publicnode.com"
  );
}
