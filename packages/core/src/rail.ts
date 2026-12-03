/**
 * Payment rail contract. Chinmay codes Scout/MCP against this with a fake rail until
 * `@autark/rail-hedera` lands. Only plain data crosses the boundary — never SDK clients.
 */

export interface PaymentRequirements {
  scheme: "exact";
  network: string;
  asset: string;
  payTo: string;
  amount: string;
  maxTimeoutSeconds: number;
  extra?: Record<string, unknown>;
}

export interface PaymentPayload {
  x402Version: 2;
  accepted: PaymentRequirements;
  payload: unknown;
}

export interface VerifyResult {
  valid: boolean;
  reason?: string;
  payer?: string;
}

export interface SettleResult {
  success: boolean;
  /** Hedera transaction id (or chain hash on other rails). */
  transaction?: string;
  reason?: string;
}

export type LookupStatus = "success" | "failed" | "pending" | "not_found";

export interface LookupResult {
  status: LookupStatus;
  transaction?: string;
  paidTo?: string;
  amount?: string;
}

export interface RequirementsInput {
  payTo: string;
  amount: bigint;
  resource: string;
  description?: string;
}

export interface PaymentRail {
  readonly network: string;
  readonly asset: string;

  requirements(input: RequirementsInput): PaymentRequirements | Promise<PaymentRequirements>;
  verify(payload: PaymentPayload, requirements: PaymentRequirements): Promise<VerifyResult>;
  settle(payload: PaymentPayload, requirements: PaymentRequirements): Promise<SettleResult>;
  sign(requirements: PaymentRequirements): Promise<PaymentPayload>;
  /** Replay-guard key. On Hedera this is the payer's transaction ID. */
  replayKey(payload: PaymentPayload): string;
  lookup(key: string): Promise<LookupResult>;
  explorerTx(transaction: string): string;
}

/** Offline stub so Scout/MCP can develop before rail-hedera lands. */
export class FakePaymentRail implements PaymentRail {
  readonly network = "hedera:testnet";
  readonly asset: string;
  private n = 0;

  constructor(asset = "0.0.0") {
    this.asset = asset;
  }

  requirements(input: RequirementsInput): PaymentRequirements {
    return {
      scheme: "exact",
      network: this.network,
      asset: this.asset,
      payTo: input.payTo,
      amount: input.amount.toString(),
      maxTimeoutSeconds: 120,
      extra: { feePayer: "0.0.0", resource: input.resource, description: input.description },
    };
  }

  async verify(): Promise<VerifyResult> {
    return { valid: true, payer: "0.0.fake-payer" };
  }

  async settle(): Promise<SettleResult> {
    this.n += 1;
    return { success: true, transaction: `0.0.0-${Date.now()}-${this.n}` };
  }

  async sign(requirements: PaymentRequirements): Promise<PaymentPayload> {
    this.n += 1;
    return {
      x402Version: 2,
      accepted: requirements,
      payload: { transaction: `fake-signed-${this.n}`, transactionId: `0.0.fake@${Date.now()}.${this.n}` },
    };
  }

  replayKey(payload: PaymentPayload): string {
    const p = payload.payload as { transactionId?: string } | undefined;
    return p?.transactionId ?? JSON.stringify(payload.payload);
  }

  async lookup(): Promise<LookupResult> {
    return { status: "not_found" };
  }

  explorerTx(transaction: string): string {
    return `https://hashscan.io/testnet/transaction/${encodeURIComponent(transaction)}`;
  }
}
