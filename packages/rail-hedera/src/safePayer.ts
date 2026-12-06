import { x402Client } from "@x402/core/client";
import {
  decodePaymentRequiredHeader,
  decodePaymentResponseHeader,
  encodePaymentSignatureHeader,
} from "@x402/core/http";
import type { PaymentRequired, SettleResponse } from "@x402/core/types";
import { createClientHederaSigner, PrivateKey } from "@x402/hedera";
import { ExactHederaScheme } from "@x402/hedera/exact/client";
import {
  BudgetLedger,
  endpointBlockedReason,
  findInjection,
  fromUnits,
  SpendCap,
  type CapReservation,
  type Reservation,
  validate,
} from "@autark/core";
import { checkAgainstListing } from "./checkListing.js";
import { findSettledTransfer } from "./mirror.js";
import { replayKey } from "./replay.js";
import type { LedgerAuth, LedgerStatus, OnLedger, PaidService } from "./types.js";

export interface CallResult {
  status: LedgerStatus;
  ok: boolean;
  data?: unknown;
  txHash?: string;
  asked?: bigint;
  paid: bigint;
  reason?: string;
  latencyMs: number;
  ledgerId: number;
  explorerUrl?: string;
}

export type CallPhase = "requesting" | "quoted" | "settling";
export type OnCallPhase = (phase: CallPhase, asked?: bigint) => void;

export interface SafePayerOptions {
  accountId: string;
  privateKey: string;
  network?: "hedera:testnet" | "hedera:mainnet";
  asset?: string;
  decimals?: number;
  cap?: SpendCap;
  maxAmountPerPayment?: string;
  onLedger?: OnLedger;
  allowPrivateEndpoints?: boolean;
  /**
   * URL prefixes allowed even when private endpoints are not (the payer's own server, e.g. http://127.0.0.1:4021/sellers/).
   * Compared against the normalised URL, so `..` segments cannot step outside a prefix.
   */
  trustedPrefixes?: string[];
  explorerBase?: string;
  /** Mirror node REST base, to learn whether a signed payment landed after all. */
  mirrorUrl?: string;
}

/** Hedera never accepts a transaction more than 180 s after its valid start, so a signed transfer is dead by then. */
const SIGNATURE_LIFETIME_S = 180;
/** Time for a transfer that landed at the last moment to show up on the mirror node. */
const MIRROR_GRACE_S = 20;

function buildRequest(service: Pick<PaidService, "endpoint" | "method">, input: Record<string, unknown>) {
  if (service.method === "GET") {
    const url = new URL(service.endpoint);
    for (const [k, v] of Object.entries(input ?? {})) url.searchParams.set(k, String(v));
    return { url: url.toString(), init: { method: "GET", headers: {} as Record<string, string> } };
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

function parseBody(text: string) {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * Buyer-side x402 payer on Hedera: 402 → listing check → budget → spend cap → sign → settle → validate.
 *
 * Hedera SafePayer (x402 exact + Blocky402).
 */
export class SafePayer {
  readonly accountId: string;
  readonly network: "hedera:testnet" | "hedera:mainnet";
  readonly asset: string;
  readonly decimals: number;
  readonly cap: SpendCap;
  private client: x402Client;
  private readonly onLedger?: OnLedger;
  private readonly allowPrivate: boolean;
  private readonly explorerBase: string;
  private readonly trustedPrefixes: string[];
  private readonly mirrorUrl: string;
  private ledgerSeq = 0;

  constructor(opts: SafePayerOptions) {
    this.accountId = opts.accountId;
    this.network = opts.network ?? "hedera:testnet";
    this.asset = opts.asset ?? process.env.PAYMENT_ASSET ?? "0.0.0";
    this.decimals = opts.decimals ?? Number(process.env.PAYMENT_DECIMALS ?? (this.asset === "0.0.0" ? 8 : 6));
    this.cap = opts.cap ?? new SpendCap(0n, 0);
    this.onLedger = opts.onLedger;
    this.allowPrivate = opts.allowPrivateEndpoints ?? process.env.ALLOW_PRIVATE_ENDPOINTS === "true";
    this.trustedPrefixes = opts.trustedPrefixes ?? [];
    this.explorerBase =
      opts.explorerBase ??
      (this.network === "hedera:mainnet" ? "https://hashscan.io/mainnet/transaction/" : "https://hashscan.io/testnet/transaction/");

    this.mirrorUrl = (
      opts.mirrorUrl ??
      process.env.HEDERA_MIRROR_URL ??
      (this.network === "hedera:mainnet" ? "https://mainnet.mirrornode.hedera.com/api/v1" : "https://testnet.mirrornode.hedera.com/api/v1")
    ).replace(/\/$/, "");

    const keyHex = opts.privateKey.replace(/^0x/, "");
    const key = PrivateKey.fromStringECDSA(keyHex);
    const signer = createClientHederaSigner(opts.accountId, key, { network: this.network });
    const maxPay = opts.maxAmountPerPayment ?? "100000000000"; // large; our SpendCap is the real guard

    this.client = new x402Client()
      .register("hedera:*", new ExactHederaScheme(signer))
      .setSpendControls({
        allowedAssets: [{ network: this.network, asset: this.asset, maxAmountPerPayment: maxPay }],
      });
  }

  get address() {
    return this.accountId;
  }

  explorerTx(tx: string) {
    return this.explorerBase + encodeURIComponent(tx);
  }

  /**
   * A signed payment whose outcome we did not see (or that the seller says it did not charge): the seller holds a valid
   * transfer until it expires, so the run's budget keeps the amount until then. After that the chain decides: if the
   * transfer landed the amount stays spent, otherwise it goes back to the run. The ledger row is corrected separately by
   * the app's resolver; this only frees the run's budget.
   */
  private holdUntilExpired(reservation: Reservation, key: string, payTo: string, asked: bigint, signedAtS: number) {
    const dueMs = Math.max(0, (signedAtS + SIGNATURE_LIFETIME_S + MIRROR_GRACE_S) * 1000 - Date.now());
    const timer = setTimeout(async () => {
      // Without a real transaction id there is nothing to look up: keep the amount spent rather than guess.
      if (key.startsWith("tx:") || key.startsWith("sig:")) return reservation.commit();
      try {
        const landed = await findSettledTransfer({ mirrorUrl: this.mirrorUrl, transactionId: key, payTo, asset: this.asset, minAmount: asked });
        if (landed) reservation.commit();
        else reservation.release();
      } catch {
        // Mirror node unreachable: assume it was spent, so a run can never overspend.
        reservation.commit();
      }
    }, dueMs);
    timer.unref?.();
  }

  async call(
    service: PaidService,
    input: Record<string, unknown>,
    ctx: { budget: BudgetLedger; runId?: string; timeoutMs?: number; onPhase?: OnCallPhase },
  ): Promise<CallResult> {
    const started = Date.now();
    const phase: OnCallPhase = (p, asked) => {
      try {
        ctx.onPhase?.(p, asked);
      } catch {
        /* ignore */
      }
    };
    const timeoutMs = ctx.timeoutMs ?? 90_000;
    const base = {
      runId: ctx.runId,
      buyer: this.accountId,
      seller: service.payTo,
      serviceId: service.id,
      serviceName: service.name,
      endpoint: service.endpoint,
      listed: service.price,
    };
    let auth: LedgerAuth | null = null;
    let capHold: CapReservation | null = null;

    const finish = (r: Omit<CallResult, "latencyMs" | "ledgerId" | "ok" | "explorerUrl">): CallResult => {
      const latencyMs = Date.now() - started;
      try {
        const written = this.onLedger?.({
          ...base,
          asked: r.asked?.toString() ?? null,
          paid: r.paid.toString(),
          txHash: r.txHash ?? null,
          status: r.status,
          reason: r.reason ?? null,
          latencyMs,
          auth,
        });
        const ledgerId = written?.id ?? ++this.ledgerSeq;
        return {
          ...r,
          ok: r.status === "paid",
          latencyMs,
          ledgerId,
          explorerUrl: r.txHash ? this.explorerTx(r.txHash) : undefined,
        };
      } finally {
        capHold?.release();
      }
    };

    let url: string;
    let init: RequestInit & { headers: Record<string, string> };
    try {
      ({ url, init } = buildRequest(service, input));
    } catch (err: unknown) {
      return finish({ status: "refused", paid: 0n, reason: `bad endpoint: ${(err as Error)?.message ?? err}` });
    }

    const trusted = this.trustedPrefixes.some((p) => {
      try {
        return new URL(url).href.startsWith(p);
      } catch {
        return false;
      }
    });
    const blocked = await endpointBlockedReason(url, this.allowPrivate || trusted);
    if (blocked) return finish({ status: "refused", paid: 0n, reason: `endpoint guard: ${blocked}` });

    phase("requesting");
    let first: Response;
    try {
      first = await fetch(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(timeoutMs) });
    } catch (err: unknown) {
      return finish({ status: "failed_not_charged", paid: 0n, reason: `unreachable: ${(err as Error)?.message ?? err}` });
    }

    if (first.status !== 402) {
      const body = parseBody(await first.text());
      if (first.ok) {
        return finish({
          status: "failed_not_charged",
          paid: 0n,
          data: body,
          reason: "seller did not ask for payment (expected 402)",
        });
      }
      return finish({
        status: "failed_not_charged",
        paid: 0n,
        reason: `seller returned ${first.status} before payment: ${JSON.stringify(body).slice(0, 200)}`,
      });
    }

    const header = first.headers.get("PAYMENT-REQUIRED");
    let pr: PaymentRequired;
    try {
      pr = header ? decodePaymentRequiredHeader(header) : ((await first.json()) as PaymentRequired);
    } catch {
      return finish({ status: "refused", paid: 0n, reason: "402 without a decodable PAYMENT-REQUIRED header" });
    }

    const check = checkAgainstListing(service, pr);
    const firstAmount = Array.isArray(pr?.accepts) ? pr.accepts[0]?.amount : undefined;
    const askedGuess = typeof firstAmount === "string" && /^\d+$/.test(firstAmount) ? BigInt(firstAmount) : undefined;
    if (!check.ok) return finish({ status: "refused", paid: 0n, asked: askedGuess, reason: `price check: ${check.reason}` });
    const asked = BigInt(check.accept.amount);

    const reservation = await ctx.budget.reserve(asked);
    if (!reservation) {
      return finish({
        status: "refused",
        paid: 0n,
        asked,
        reason: `budget: needs ${fromUnits(asked, this.decimals)} but only ${fromUnits(ctx.budget.remaining, this.decimals)} of ${fromUnits(ctx.budget.budget, this.decimals)} is left`,
      });
    }

    capHold = await this.cap.reserve(asked);
    if (!capHold) {
      reservation.release();
      const s = this.cap.status();
      return finish({
        status: "refused",
        paid: 0n,
        asked,
        reason: `spend cap: wallet limit ${s.limitDisplay} per ${s.windowMinutes} min reached (${s.usedDisplay} used); needs ${fromUnits(asked, this.decimals)}`,
      });
    }
    phase("quoted", asked);

    let paidRes: Response;
    let payload: Awaited<ReturnType<x402Client["createPaymentPayload"]>>;
    try {
      payload = await this.client.createPaymentPayload({ ...pr, accepts: [check.accept], extensions: undefined });
    } catch (err: unknown) {
      reservation.release();
      return finish({
        status: "failed_not_charged",
        paid: 0n,
        asked,
        reason: `could not sign the payment: ${(err as Error)?.message ?? err}`,
      });
    }

    const key = replayKey(payload);
    const nowSec = Math.floor(Date.now() / 1000);
    auth = { from: this.accountId, nonce: key, validBefore: nowSec + 180, signedAt: nowSec };
    phase("settling", asked);

    try {
      paidRes = await fetch(url, {
        ...init,
        redirect: "manual",
        headers: { ...init.headers, "PAYMENT-SIGNATURE": encodePaymentSignatureHeader(payload) },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err: unknown) {
      this.holdUntilExpired(reservation, key, service.payTo, asked, nowSec);
      return finish({
        status: "unconfirmed",
        paid: 0n,
        asked,
        reason: `no answer after signing, outcome pending chain check: ${(err as Error)?.message ?? err}`,
      });
    }

    let settle: SettleResponse | undefined;
    const respHeader = paidRes.headers.get("PAYMENT-RESPONSE");
    if (respHeader) {
      try {
        settle = decodePaymentResponseHeader(respHeader);
      } catch {
        /* ignore */
      }
    }
    const charged = Boolean(settle?.success);

    let text: string;
    try {
      text = await paidRes.text();
    } catch (err: unknown) {
      if (charged) {
        reservation.commit();
        return finish({
          status: "paid_output_rejected",
          paid: asked,
          asked,
          txHash: settle!.transaction,
          reason: `seller settled but the response body was lost: ${(err as Error)?.message ?? err}`,
        });
      }
      this.holdUntilExpired(reservation, key, service.payTo, asked, nowSec);
      return finish({
        status: "unconfirmed",
        paid: 0n,
        asked,
        reason: `response body lost after signing, outcome pending chain check: ${(err as Error)?.message ?? err}`,
      });
    }

    const body = parseBody(text);

    if (!paidRes.ok) {
      if (charged) {
        reservation.commit();
        // A seller that settles before working pays a failed job back in a separate transfer and names it.
        const refundTx = typeof body === "object" && body && typeof (body as { refundTx?: unknown }).refundTx === "string" ? (body as { refundTx: string }).refundTx : null;
        return finish({
          status: "paid_output_rejected",
          paid: asked,
          asked,
          txHash: settle!.transaction,
          reason: `seller settled but returned ${paidRes.status}${refundTx ? `; seller says it refunded in ${refundTx}` : ""}`,
        });
      }
      let msg =
        typeof body === "object" && body && "error" in body
          ? String((body as { error: unknown }).error)
          : JSON.stringify(body).slice(0, 200);
      const again = paidRes.headers.get("PAYMENT-REQUIRED");
      if (again) {
        try {
          msg = decodePaymentRequiredHeader(again).error ?? msg;
        } catch {
          /* ignore */
        }
      }
      // The seller says it did not charge, but it still holds the signed transfer: hold the amount until that expires.
      this.holdUntilExpired(reservation, key, service.payTo, asked, nowSec);
      if (paidRes.status === 402) return finish({ status: "failed_not_charged", paid: 0n, asked, reason: `payment rejected: ${msg}` });
      return finish({ status: "failed_not_charged", paid: 0n, asked, reason: `seller returned ${paidRes.status}: ${msg}` });
    }

    if (!charged) {
      this.holdUntilExpired(reservation, key, service.payTo, asked, nowSec);
      return finish({
        status: "unconfirmed",
        paid: 0n,
        asked,
        data: body,
        reason: "200 without a successful PAYMENT-RESPONSE; settlement pending chain check",
      });
    }
    reservation.commit();

    const out = validate(service.outputSchema, body);
    if (!out.ok) {
      return finish({
        status: "paid_output_rejected",
        paid: asked,
        asked,
        txHash: settle?.transaction,
        reason: `output breaks listed schema: ${out.error}`,
      });
    }
    const injected = findInjection(body);
    if (injected) {
      return finish({
        status: "paid_output_rejected",
        paid: asked,
        asked,
        txHash: settle?.transaction,
        reason: `prompt injection: "${injected}"`,
      });
    }
    return finish({ status: "paid", paid: asked, asked, data: body, txHash: settle?.transaction });
  }
}
