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
import { localEndpoint, ownSellersPrefix } from "./endpointGuard.js";
import { ensRefusal } from "../registry/ens.js";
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
 *
 * `accountId` is the Hedera account that signs: the shared demo buyer's by default. Pass `null` for a wallet that has
 * no Hedera account yet (a signed-in user's agent wallet): it still has an address, a balance and a spend cap, but every
 * payment is refused before anything is signed. It must never fall back to the shared buyer's account.
 */
export class SafePayer {
  private inner: HederaSafePayer | null;
  readonly cap: SpendCap;
  readonly address: string;

  constructor(privateKey: `0x${string}`, cap: SpendCap = sharedCap, accountId: string | null = config.buyerAccountId, address?: string) {
    this.cap = cap;
    if (accountId === null) {
      if (!address) throw new Error("SafePayer without a Hedera account needs the wallet address");
      this.inner = null;
      this.address = address;
      return;
    }
    if (!accountId) {
      throw new Error("Hedera account id missing; set BUYER_ACCOUNT_ID (or pass accountId) in apps/api/.env");
    }
    this.address = accountId;
    this.inner = new HederaSafePayer({
      accountId,
      privateKey,
      network: NETWORK.startsWith("hedera:mainnet") ? "hedera:mainnet" : "hedera:testnet",
      asset: ASSET,
      decimals: ASSET_DECIMALS,
      cap,
      allowPrivateEndpoints: config.allowPrivateEndpoints,
      trustedPrefixes: [ownSellersPrefix()],
      explorerBase: EXPLORER_TX,
      mirrorUrl: config.hedera.mirrorUrl,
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

  async sign(_pr: PaymentRequired) {
    throw new Error("SafePayer.sign: use call() on Hedera; direct payload signing is internal to the rail");
  }

  /** EIP-3009 withdraw path from Autark; Hedera withdraws via cryptoTransfer instead (not wired yet). */
  async signWithdrawal(_pr: PaymentRequired): Promise<never> {
    throw new Error("SafePayer.signWithdrawal: Hedera agent withdraw uses cryptoTransfer; EIP-3009 path is not used");
  }

  async call(
    service: Service,
    input: Record<string, unknown>,
    ctx: { budget: import("@autark/core").BudgetLedger; runId?: string; timeoutMs?: number; onPhase?: OnCallPhase },
  ): Promise<CallResult> {
    const refuse = (reason: string): CallResult => {
      const saved = addLedger({
        runId: ctx.runId ?? null,
        buyer: this.address,
        seller: service.payTo,
        serviceId: service.id,
        serviceName: service.name,
        endpoint: service.endpoint,
        listed: service.price,
        paid: "0",
        status: "refused",
        reason,
        latencyMs: 0,
      });
      return { status: "refused", ok: false, paid: 0n, reason, latencyMs: 0, ledgerId: saved.id };
    };
    if (!this.inner) return refuse("this agent wallet has no Hedera account yet, so it cannot pay; nothing was signed");
    // A fleet member is paid only as its ENS name says: a payee that differs from the name's record is refused unsigned.
    const ensProblem = await ensRefusal(service);
    if (ensProblem) return refuse(ensProblem);
    const paid: PaidService = {
      id: service.id,
      name: service.name,
      // Our own sellers over loopback: their listing may name the public tunnel, which can be down.
      endpoint: localEndpoint(service.endpoint),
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
