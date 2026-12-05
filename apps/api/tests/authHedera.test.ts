import { proto } from "@hiero-ledger/proto";
import { PrivateKey } from "@hiero-ledger/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prefixMessageToSign, verifyHederaSignature } from "../src/auth/hedera.js";
import { auth } from "../src/auth/routes.js";
import { loginMessage, parseLoginMessage } from "../src/auth/session.js";
import { config } from "../src/config.js";
import { db } from "../src/db.js";

const ORIGIN = "http://localhost:3000";
const ACCOUNT = "0.0.4242";

type Wallet = { key: PrivateKey; type: "ED25519" | "ECDSA_SECP256K1" };
const ed = (): Wallet => ({ key: PrivateKey.generateED25519(), type: "ED25519" });
const ecdsa = (): Wallet => ({ key: PrivateKey.generateECDSA(), type: "ECDSA_SECP256K1" });

/** What HashPack returns from hedera_signMessage: a base64 SignatureMap over the prefixed message. */
function signatureMap(w: Wallet, message: string, opts: { prefix?: boolean } = {}): string {
  const signed = opts.prefix === false ? Buffer.from(message) : Buffer.from(prefixMessageToSign(message));
  const sig = w.key.sign(signed);
  const pair = { pubKeyPrefix: w.key.publicKey.toBytesRaw(), ...(w.type === "ED25519" ? { ed25519: sig } : { ECDSASecp256k1: sig }) };
  return Buffer.from(proto.SignatureMap.encode({ sigPair: [pair] }).finish()).toString("base64");
}

/** The account the fake mirror node knows, and how it answers. */
let onChain: Wallet;
let mirror: (url: string) => Response;

const mirrorAccount = (w: Wallet, over: Record<string, unknown> = {}) =>
  new Response(JSON.stringify({ account: ACCOUNT, deleted: false, key: { _type: w.type, key: w.key.publicKey.toStringRaw() }, ...over }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });

beforeEach(() => {
  db.exec("DELETE FROM auth_nonces; DELETE FROM sessions; DELETE FROM users;");
  onChain = ed();
  mirror = () => mirrorAccount(onChain);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string | URL) => {
      const u = String(url);
      if (!u.startsWith(config.hedera.mirrorUrl)) throw new Error(`unexpected fetch ${u}`);
      return mirror(u);
    }),
  );
});

afterEach(() => vi.unstubAllGlobals());

async function challenge(account = ACCOUNT) {
  const res = await auth.request(`/challenge?${new URLSearchParams({ address: account, uri: ORIGIN })}`);
  return { res, ...((await res.json()) as { nonce: string; message: string }) };
}

const login = (body: Record<string, unknown>) =>
  auth.request("/login", { method: "POST", headers: { "Content-Type": "application/json", origin: ORIGIN }, body: JSON.stringify(body) });

describe("sign-in with a Hedera account (HashPack)", () => {
  it("the challenge names the Hedera account and network, and round-trips through the parser", async () => {
    const { res, message, nonce } = await challenge();
    expect(res.status).toBe(200);
    expect(message).toMatch(/^localhost:3000 wants you to sign in with your Hedera account:\n0\.0\.4242\n/);
    expect(message).toContain(`Network: hedera:${config.hedera.network}\n`);
    expect(message).not.toContain("Chain ID");
    expect(message).toContain(`Nonce: ${nonce}`);
    const fields = parseLoginMessage(message)!;
    expect(fields.address).toBe(ACCOUNT);
    expect(loginMessage(fields)).toBe(message);
  });

  it("an ED25519 account (HashPack's default) signs in, and the session is the account id", async () => {
    const { message } = await challenge();
    const res = await login({ message, signatureMap: signatureMap(onChain, message) });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ address: ACCOUNT });
    const cookie = (res.headers.get("set-cookie") ?? "").split(";")[0];
    expect(await (await auth.request("/me", { headers: { cookie } })).json()).toEqual({ address: ACCOUNT, operator: false });
    expect(db.prepare("SELECT COUNT(*) AS n FROM users WHERE address = ?").get(ACCOUNT)).toEqual({ n: 1 });
  });

  it("an ECDSA account signs in too", async () => {
    onChain = ecdsa();
    const { message } = await challenge();
    expect((await login({ message, signatureMap: signatureMap(onChain, message) })).status).toBe(200);
  });

  it("a key that is not the account's current key is refused", async () => {
    const { message } = await challenge();
    const res = await login({ message, signatureMap: signatureMap(ed(), message) });
    expect(res.status).toBe(401);
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("a signature over the bare message (without the Hedera prefix) is refused", async () => {
    const { message } = await challenge();
    expect((await login({ message, signatureMap: signatureMap(onChain, message, { prefix: false }) })).status).toBe(401);
  });

  it("a signature for a different message is refused, and the code stays usable", async () => {
    const { message } = await challenge();
    const other = message.replace(/Issued At: .*/, `Issued At: ${new Date(Date.now() - 1000).toISOString()}`);
    expect((await login({ message, signatureMap: signatureMap(onChain, other) })).status).toBe(401);
    expect((await login({ message, signatureMap: signatureMap(onChain, message) })).status).toBe(200);
  });

  it("the sign-in code works once", async () => {
    const { message } = await challenge();
    const sm = signatureMap(onChain, message);
    expect((await login({ message, signatureMap: sm })).status).toBe(200);
    expect((await login({ message, signatureMap: sm })).status).toBe(401);
  });

  it("unknown, deleted and multi-key accounts cannot sign in", async () => {
    for (const answer of [
      () => new Response("{}", { status: 404 }),
      () => mirrorAccount(onChain, { deleted: true }),
      () => mirrorAccount(onChain, { key: { _type: "ProtobufEncoded", key: "0a0b" } }),
      () => mirrorAccount(onChain, { account: "0.0.9999" }),
    ]) {
      mirror = answer;
      const { message } = await challenge();
      expect((await login({ message, signatureMap: signatureMap(onChain, message) })).status).toBe(401);
    }
  });

  it("a mirror node that cannot be reached is a retryable error, not a sign-in", async () => {
    mirror = () => {
      throw new TypeError("mirror down");
    };
    const { message } = await challenge();
    expect((await login({ message, signatureMap: signatureMap(onChain, message) })).status).toBe(503);
  });

  it("an EVM signature or a missing or garbled signature map is refused for a Hedera account", async () => {
    const { message } = await challenge();
    expect((await login({ message, signature: "0x" + "11".repeat(65) })).status).toBe(400);
    expect((await login({ message, signatureMap: "!!not base64 proto!!" })).status).toBe(401);
  });

  it("the challenge refuses anything that is neither a 0x address nor a 0.0.x account", async () => {
    for (const a of ["0.0.", "0.0.12a", "1.2.3", "0.0.1;drop"]) expect((await challenge(a)).res.status).toBe(400);
  });
});

describe("verifyHederaSignature", () => {
  it("skips pairs for other keys and finds the matching one", () => {
    const w = ed();
    const stranger = ed();
    const message = "hello";
    const signed = Buffer.from(prefixMessageToSign(message));
    const map = proto.SignatureMap.encode({
      sigPair: [
        { pubKeyPrefix: stranger.key.publicKey.toBytesRaw(), ed25519: stranger.key.sign(signed) },
        { pubKeyPrefix: w.key.publicKey.toBytesRaw(), ed25519: w.key.sign(signed) },
      ],
    }).finish();
    const b64 = Buffer.from(map).toString("base64");
    expect(verifyHederaSignature(message, b64, { type: "ED25519", key: w.key.publicKey.toStringRaw() })).toBe(true);
    expect(verifyHederaSignature(message, b64, { type: "ED25519", key: ed().key.publicKey.toStringRaw() })).toBe(false);
  });
});
