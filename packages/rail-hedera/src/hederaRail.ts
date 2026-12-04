import type {
  LookupResult,
  PaymentPayload as CorePayload,
  PaymentRail,
  PaymentRequirements as CoreRequirements,
  RequirementsInput,
  SettleResult,
  VerifyResult,
} from "@autark/core";
import { createClientHederaSigner, PrivateKey } from "@x402/hedera";
import { ExactHederaScheme } from "@x402/hedera/exact/client";
import type { PaymentPayload, PaymentRequirements } from "@x402/core/types";
import { mirrorTransactionId } from "./mirror.js";
import { replayKey as hederaReplayKey } from "./replay.js";

export interface HederaRailOptions {
  network?: "hedera:testnet" | "hedera:mainnet";
  asset?: string;
  blockyUrl?: string;
  mirrorUrl?: string;
  feePayer?: string;
  /** Required for sign(). */
  accountId?: string;
  privateKey?: string;
}

/**
 * PaymentRail on Hedera via Blocky402 + @x402/hedera.
 * Never exports SDK Client objects — plain data only.
 */
export class HederaPaymentRail implements PaymentRail {
  readonly network: "hedera:testnet" | "hedera:mainnet";
  readonly asset: string;
  private feePayer?: string;
  private readonly blockyUrl: string;
  private readonly mirrorUrl: string;
  private readonly accountId?: string;
  private readonly privateKey?: string;
  private scheme?: ExactHederaScheme;

  constructor(opts: HederaRailOptions = {}) {
    this.network = opts.network ?? "hedera:testnet";
    this.asset = opts.asset ?? process.env.PAYMENT_ASSET ?? "0.0.0";
    this.blockyUrl = (opts.blockyUrl ?? process.env.BLOCKY402_URL ?? "https://api.testnet.blocky402.com").replace(
      /\/$/,
      "",
    );
    this.mirrorUrl = (
      opts.mirrorUrl ??
      process.env.HEDERA_MIRROR_URL ??
      "https://testnet.mirrornode.hedera.com/api/v1"
    ).replace(/\/$/, "");
    this.feePayer = opts.feePayer;
    this.accountId = opts.accountId;
    this.privateKey = opts.privateKey;
  }

  async ensureFeePayer(): Promise<string> {
    if (this.feePayer) return this.feePayer;
    const res = await fetch(`${this.blockyUrl}/supported`);
    if (!res.ok) throw new Error(`Blocky402 /supported failed: ${res.status}`);
    const body = (await res.json()) as {
      signers?: Record<string, string[]>;
      kinds?: { network: string; extra?: { feePayer?: string } }[];
    };
    const fromSigner = body.signers?.["hedera:*"]?.[0];
    const fromKind = body.kinds?.find((k) => k.network === this.network)?.extra?.feePayer;
    this.feePayer = fromSigner ?? fromKind;
    if (!this.feePayer) throw new Error("Blocky402 did not advertise a Hedera feePayer");
    return this.feePayer;
  }

  async requirements(input: RequirementsInput): Promise<CoreRequirements> {
    const feePayer = await this.ensureFeePayer();
    return {
      scheme: "exact",
      network: this.network,
      asset: this.asset,
      payTo: input.payTo,
      amount: input.amount.toString(),
      maxTimeoutSeconds: 120,
      extra: { feePayer, resource: input.resource, description: input.description },
    };
  }

  private async postFacilitator<T>(path: "/verify" | "/settle", payload: CorePayload, requirements: CoreRequirements): Promise<T> {
    const res = await fetch(`${this.blockyUrl}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        x402Version: 2,
        paymentPayload: payload,
        paymentRequirements: requirements,
      }),
    });
    const body = (await res.json()) as T & { message?: string };
    if (!res.ok) throw new Error(body.message ?? `${path} failed: ${res.status}`);
    return body;
  }

  async verify(payload: CorePayload, requirements: CoreRequirements): Promise<VerifyResult> {
    const result = await this.postFacilitator<{
      isValid: boolean;
      invalidReason?: string;
      invalidMessage?: string;
      payer?: string;
    }>("/verify", payload, requirements);
    return {
      valid: Boolean(result.isValid),
      reason: result.invalidMessage ?? result.invalidReason,
      payer: result.payer,
    };
  }

  async settle(payload: CorePayload, requirements: CoreRequirements): Promise<SettleResult> {
    const result = await this.postFacilitator<{
      success: boolean;
      transaction?: string;
      errorReason?: string;
      errorMessage?: string;
    }>("/settle", payload, requirements);
    return {
      success: Boolean(result.success),
      transaction: result.transaction,
      reason: result.errorMessage ?? result.errorReason,
    };
  }

  private getScheme(): ExactHederaScheme {
    if (this.scheme) return this.scheme;
    if (!this.accountId || !this.privateKey) {
      throw new Error("HederaPaymentRail.sign requires accountId + privateKey");
    }
    const key = PrivateKey.fromStringECDSA(this.privateKey.replace(/^0x/, ""));
    const signer = createClientHederaSigner(this.accountId, key, { network: this.network });
    this.scheme = new ExactHederaScheme(signer);
    return this.scheme;
  }

  async sign(requirements: CoreRequirements): Promise<CorePayload> {
    const feePayer = (requirements.extra as { feePayer?: string } | undefined)?.feePayer ?? (await this.ensureFeePayer());
    const req = {
      ...requirements,
      extra: { ...requirements.extra, feePayer },
    } as PaymentRequirements;
    const signed = await this.getScheme().createPaymentPayload(2, req);
    return {
      x402Version: 2,
      accepted: requirements,
      payload: signed.payload,
    };
  }

  replayKey(payload: CorePayload): string {
    return hederaReplayKey(payload as PaymentPayload);
  }

  async lookup(key: string): Promise<LookupResult> {
    if (key.startsWith("tx:") || key.startsWith("sig:")) return { status: "not_found" };
    const res = await fetch(`${this.mirrorUrl}/transactions/${encodeURIComponent(mirrorTransactionId(key))}`);
    if (res.status === 404) return { status: "not_found" };
    if (!res.ok) return { status: "pending" };
    const body = (await res.json()) as { transactions?: { result?: string; transaction_id?: string }[] };
    const tx = body.transactions?.[0];
    if (!tx) return { status: "not_found" };
    if (tx.result === "SUCCESS") return { status: "success", transaction: tx.transaction_id ?? key };
    if (tx.result) return { status: "failed", transaction: tx.transaction_id ?? key };
    return { status: "pending", transaction: tx.transaction_id ?? key };
  }

  explorerTx(transaction: string): string {
    const net = this.network === "hedera:mainnet" ? "mainnet" : "testnet";
    return `https://hashscan.io/${net}/transaction/${encodeURIComponent(transaction)}`;
  }
}
