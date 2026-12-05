import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { getAddress, isAddress, recoverMessageAddress } from "viem";
import { config } from "../config.js";
import { isOwnerWallet } from "./operator.js";
import { SESSION_COOKIE } from "../http/cors.js";
import { accountKey, isHederaAccount, verifyHederaSignature } from "./hedera.js";
import {
  consumeNonce,
  createNonce,
  createSession,
  deleteSession,
  loginMessage,
  NONCE_TTL_MS,
  parseLoginMessage,
  SESSION_TTL_MS,
  sessionAddress,
} from "./session.js";

export const auth = new Hono();

export { SESSION_COOKIE };

/** The wallet address (lower case) signed in on this request, or null for a logged-out visitor. */
export const currentUser = (c: Context): string | null => sessionAddress(getCookie(c, SESSION_COOKIE));

/** Step 1 of signing in: the server makes the one-time code and the exact text the wallet must sign. */
auth.get("/challenge", (c) => {
  const { address, uri } = c.req.query();
  const hedera = Boolean(address && isHederaAccount(address));
  if (!address || (!hedera && !isAddress(address, { strict: false })))
    return c.json({ error: "address (a 0x... wallet or a 0.0.x Hedera account) is required" }, 400);
  let origin: string;
  try {
    const u = new URL(uri ?? "");
    if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("scheme");
    origin = u.origin;
  } catch {
    return c.json({ error: "uri must be the site address, e.g. https://example.com" }, 400);
  }
  if (!config.siteOrigins.includes(origin)) return c.json({ error: `sign-in only works from this site (${config.siteOrigins.join(", ")})` }, 400);
  try {
    const nonce = createNonce();
    return c.json({ nonce, message: loginMessage({ address: hedera ? address : getAddress(address), nonce, issuedAt: new Date().toISOString(), uri: origin }) });
  } catch (err: any) {
    return c.json({ error: err.message }, 429);
  }
});

// Only for tests and scripts that build the message themselves.
auth.get("/nonce", (c) => {
  try {
    return c.json({ nonce: createNonce() });
  } catch (err: any) {
    return c.json({ error: err.message }, 429);
  }
});

auth.post("/login", bodyLimit({ maxSize: 4096, onError: (c) => c.json({ error: "request too large" }, 413) }), async (c) => {
  const body = await c.req.json().catch(() => null);
  const { message, signature, signatureMap } = (body ?? {}) as { message?: unknown; signature?: unknown; signatureMap?: unknown };
  if (typeof message !== "string") return c.json({ error: "message (string) is required" }, 400);

  const fields = parseLoginMessage(message);
  if (!fields || message !== loginMessage(fields)) return c.json({ error: "this is not an Autark sign-in message" }, 400);
  // The message must name our own site (a phishing page's server could post one without an Origin header), and browsers
  // always send Origin on a POST, so a page on another site cannot use a signature made for ours either.
  const origin = c.req.header("origin");
  if (!config.siteOrigins.includes(fields.uri) || (origin && origin !== fields.uri))
    return c.json({ error: "sign-in message was made for a different site" }, 400);
  const issued = Date.parse(fields.issuedAt);
  if (!Number.isFinite(issued) || Math.abs(Date.now() - issued) > NONCE_TTL_MS) return c.json({ error: "sign-in message is too old, try again" }, 400);

  let signer: string;
  if (isHederaAccount(fields.address)) {
    // Hedera wallets (HashPack and others over WalletConnect) answer hedera_signMessage with a base64 SignatureMap.
    if (typeof signatureMap !== "string") return c.json({ error: "signatureMap (base64 string) is required for a Hedera account" }, 400);
    let key;
    try {
      key = await accountKey(fields.address);
    } catch {
      return c.json({ error: "could not look up the Hedera account, try again" }, 503);
    }
    if (!key) return c.json({ error: "this Hedera account was not found or is not controlled by a single key" }, 401);
    if (!verifyHederaSignature(message, signatureMap, key)) return c.json({ error: "signature does not match the account's key" }, 401);
    signer = fields.address;
  } else {
    if (typeof signature !== "string") return c.json({ error: "message and signature (strings) are required" }, 400);
    try {
      signer = await recoverMessageAddress({ message, signature: signature as `0x${string}` });
    } catch {
      return c.json({ error: "signature is not valid" }, 400);
    }
    if (signer.toLowerCase() !== fields.address.toLowerCase()) return c.json({ error: "signature does not match the address in the message" }, 401);
  }
  if (!consumeNonce(fields.nonce)) return c.json({ error: "sign-in code expired or already used, try again" }, 401);

  const session = createSession(signer);
  setCookie(c, SESSION_COOKIE, session.token, {
    httpOnly: true,
    sameSite: "Lax",
    // Follow the address the browser is actually on: a Secure cookie is silently dropped on a plain-http LAN address.
    secure: fields.uri.startsWith("https://"),
    path: "/",
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  });
  return c.json({ address: signer.toLowerCase() });
});

auth.get("/me", (c) => {
  const address = currentUser(c);
  return c.json({ address, operator: isOwnerWallet(address) });
});

auth.post("/logout", (c) => {
  deleteSession(getCookie(c, SESSION_COOKIE));
  deleteCookie(c, SESSION_COOKIE, { path: "/" });
  return c.json({ ok: true });
});
