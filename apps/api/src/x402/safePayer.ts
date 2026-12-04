import type { PaymentRequired } from "@x402/core/types";
import {
  SafePayer as HederaSafePayer,
  checkAgainstListing as hederaCheck,
  type CallPhase,
  type CallResult,
  type OnCallPhase,
  type PaidService,
} from "@autark/rail-hedera";
import type { SpendCap } from "@autark/core";
import { ASSET, ASSET_DECIMALS, EXPLORER_TX, NETWORK, config } from "../config.js";
import { addLedger, type Service } from "../registry/store.js";
import { spendCap as sharedCap } from "./spendCap.js";

export type { CallPhase, CallResult, OnCallPhase };
export { checkAgainstListing } from "@autark/rail-hedera";

export function buildRequest(service: Pick<Service, "endpoint" | "method">, input: Record<string, unknown>) {
  if (service.method === "GET") {
    const url = new URL(service.endpoint);
    for (const [k, v] of Object.entries(input ?? {})) url.searchParams.set(k, String(v));
    return { url: url.toString(), init: { method: "GET" as const, headers: {} as Record<string, string> } };
  }
  return {
    url: service.endpoint,
    init: {
      method: service.method,
      headers: { "Content-Type": "application/json" } as Record<string, string>,
      body: JSON.stringify(input ?? {}),
    },
  };
}

/**
 * Autark-compatible SafePayer constructor (private key only) backed by the Hedera rail.
 */
export class SafePayer {
  private inner: HederaSafePayer;
  readonly cap: SpendCap;

  constructor(privateKey: `0x${string}`, cap: SpendCap = sharedCap, accountId = config.buyerAccountId) {
    if (!accountId) {
      throw new Error("Hedera account id missing; set BUYER_ACCOUNT_ID (or pass accountId) in apps/api/.env");
    }
    this.cap = cap;
    this.inner = new HederaSafePayer({
      accountId,
      privateKey,
      network: NETWORK.startsWith("hedera:mainnet") ? "hedera:mainnet" : "hedera:testnet",
      asset: ASSET,
      decimals: ASSET_DECIMALS,
      cap,
      allowPrivateEndpoints: config.allowPrivateEndpoints,
      explorerBase: EXPLORER_TX,
      onLedger: (row) => {
        const saved = addLedger({
          runId: row.runId,
          buyer: row.buyer,
          seller: row.seller,
          serviceId: row.serviceId,
          serviceName: row.serviceName,
          endpoint: row.endpoint,
          listed: row.listed,
          asked: row.asked ?? null,
          paid: row.paid,
          txHash: row.txHash ?? null,
          status: row.status as any,
          reason: row.reason ?? null,
          latencyMs: row.latencyMs,
          auth: row.auth
            ? {
                from: row.auth.from,
                nonce: row.auth.nonce,
                validBefore: row.auth.validBefore,
                signedAt: row.auth.signedAt,
              }
            : null,
        });
        return { id: saved.id };
      },
    });
  }

  get address() {
    return this.inner.address;
  }

  async sign(_pr: PaymentRequired) {
    throw new Error("SafePayer.sign: use call() on Hedera; direct payload signing is internal to the rail");
  }

  /** EIP-3009 withdraw path from Autark; Hedera withdraws via cryptoTransfer instead (not wired yet). */
  async signWithdrawal(_pr: PaymentRequired): Promise<never> {
    throw new Error("SafePayer.signWithdrawal: Hedera agent withdraw uses cryptoTransfer; EIP-3009 path is not used");
  }

  call(
    service: Service,
    input: Record<string, unknown>,
    ctx: { budget: import("@autark/core").BudgetLedger; runId?: string; timeoutMs?: number; onPhase?: OnCallPhase },
  ): Promise<CallResult> {
    const paid: PaidService = {
      id: service.id,
      name: service.name,
      endpoint: service.endpoint,
      method: service.method,
      price: service.price,
      payTo: service.payTo,
      network: service.network || NETWORK,
      asset: service.asset || ASSET,
      inputSchema: service.inputSchema,
      outputSchema: service.outputSchema,
    };
    return this.inner.call(paid, input, ctx);
  }
}

// Keep export used by probe for typing parity
void hederaCheck;
