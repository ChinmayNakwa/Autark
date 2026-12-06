import { timingSafeEqual } from "node:crypto";
import type { Context } from "hono";
import { config } from "../config.js";
import { currentUser } from "./routes.js";
import { ensOwner, ensOwnerReadable } from "./ensOwner.js";

/**
 * Who may act as the operator: approve or cancel fleet and CFO moves, run passes, delete any listing.
 * On the web that is a signed-in wallet that owns the fleet's ENS name (ENS_PARENT_NAME), read from the chain; nothing is
 * listed in the env. OWNER_WALLETS may add more. Scripts, which have no wallet session, may send ADMIN_TOKEN in
 * x-admin-token instead; leaving ADMIN_TOKEN unset turns that path off.
 */
export const isOwnerWallet = (address: string | null): boolean => {
  if (!address) return false;
  const a = address.toLowerCase();
  return config.ownerWallets.includes(a) || a === ensOwner();
};

export const operatorConfigured = () => config.ownerWallets.length > 0 || ensOwnerReadable() || Boolean(config.adminToken);

// Constant-time: the API can be public (a tunnel), and a plain comparison leaks how much of a guess was right.
function tokenMatches(sent: string): boolean {
  const got = Buffer.from(sent);
  const want = Buffer.from(config.adminToken);
  return want.length > 0 && got.length === want.length && timingSafeEqual(got, want);
}

/** The refusal to return, or null when this request may act as the operator. */
export function requireOperator(c: Context): Response | null {
  const me = currentUser(c);
  const token = c.req.header("x-admin-token");
  if (isOwnerWallet(me) || (token && tokenMatches(token))) return null;
  if (!operatorConfigured()) return c.json({ error: "no operator is set up: set ENS_PARENT_NAME and SEPOLIA_RPC (the wallet that owns that name acts as operator) or ADMIN_TOKEN" }, 503);
  if (token) return c.json({ error: "wrong x-admin-token" }, 401);
  if (!me) return c.json({ error: "sign in with an owner wallet first" }, 401);
  if (me && !config.ownerWallets.length && !ensOwner()) return c.json({ error: "the fleet\u2019s ENS owner could not be read right now; try again in a minute" }, 503);
  return c.json({ error: "this wallet does not own the fleet\u2019s ENS name" }, 403);
}

/** Name to record against a decision: the owner wallet itself when there is one, else what the script says it is. */
export function decidedBy(c: Context, claimed: unknown, fallback: string): string {
  const me = currentUser(c);
  return isOwnerWallet(me) ? me! : String(claimed ?? fallback).slice(0, 40);
}
