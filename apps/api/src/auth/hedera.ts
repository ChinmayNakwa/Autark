import { proto } from "@hiero-ledger/proto";
import { PublicKey } from "@hiero-ledger/sdk";
import { config } from "../config.js";

/**
 * Sign-in with a Hedera account (HashPack, Blade, Kabila... over WalletConnect): the wallet signs the login message with
 * `hedera_signMessage`, which signs `"\x19Hedera Signed Message:\n" + length + message` and returns a base64
 * SignatureMap. The account's current public key comes from the mirror node, so the signature proves control of the
 * account itself, not just of some key.
 */

export const isHederaAccount = (id: string) => /^0\.0\.\d+$/.test(id);

/** The bytes a Hedera wallet actually signs for a text message (same rule as @hashgraph/hedera-wallet-connect). */
export const prefixMessageToSign = (message: string) => `\x19Hedera Signed Message:\n${message.length}${message}`;

export type AccountKey = { type: "ED25519" | "ECDSA_SECP256K1"; key: string };

/** The account's single public key from the mirror node; null if the account is unknown, deleted, or has a key list. */
export async function accountKey(accountId: string, fetchFn: typeof fetch = fetch): Promise<AccountKey | null> {
  const res = await fetchFn(`${config.hedera.mirrorUrl}/accounts/${encodeURIComponent(accountId)}?transactions=false`, {
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) return null;
  const body = (await res.json()) as { account?: string; deleted?: boolean; key?: { _type?: string; key?: string } | null };
  if (body.account !== accountId || body.deleted) return null;
  const type = body.key?._type;
  const key = body.key?.key;
  if ((type !== "ED25519" && type !== "ECDSA_SECP256K1") || !key || !/^[0-9a-fA-F]+$/.test(key)) return null;
  return { type, key: key.toLowerCase() };
}

/** True when the base64 SignatureMap holds a valid signature of `message` by exactly this account key. */
export function verifyHederaSignature(message: string, signatureMapB64: string, account: AccountKey): boolean {
  let pairs: proto.ISignaturePair[];
  try {
    pairs = proto.SignatureMap.decode(Buffer.from(signatureMapB64, "base64")).sigPair ?? [];
  } catch {
    return false;
  }
  let publicKey: PublicKey;
  try {
    publicKey = account.type === "ED25519" ? PublicKey.fromStringED25519(account.key) : PublicKey.fromStringECDSA(account.key);
  } catch {
    return false;
  }
  const raw = Buffer.from(publicKey.toBytesRaw());
  const signed = Buffer.from(prefixMessageToSign(message));
  for (const pair of pairs) {
    // A pair names its key by a prefix of the raw public key (possibly empty); skip pairs for other keys.
    const prefix = pair.pubKeyPrefix ? Buffer.from(pair.pubKeyPrefix) : Buffer.alloc(0);
    if (prefix.length && !raw.subarray(0, prefix.length).equals(prefix)) continue;
    const signature = account.type === "ED25519" ? pair.ed25519 : pair.ECDSASecp256k1;
    if (!signature?.length) continue;
    try {
      if (publicKey.verify(signed, signature)) return true;
    } catch {
      /* malformed signature: try the next pair */
    }
  }
  return false;
}
