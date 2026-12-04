import type { Context } from "hono";
import {
  decodePaymentSignatureHeader,
  encodePaymentRequiredHeader,
  encodePaymentResponseHeader,
} from "@x402/core/http";
import type { x402ResourceServer } from "@x402/core/server";
import type { PaymentPayload, PaymentRequirements } from "@x402/core/types";
import { validate, validateInput } from "@autark/core";
import { memoryReplayGuard, replayKey, type ReplayGuard } from "./replay.js";
import { findSettledTransfer } from "./mirror.js";
import { getResourceServer } from "./resourceServer.js";
import type { OnSale } from "./types.js";

export class ServiceError extends Error {
  constructor(
    message: string,
    readonly status = 502,
  ) {
    super(message);
  }
}

export interface PaidRouteOptions<I, O> {
  seller: string;
  description: string;
  /** Fixed price, or a getter so solvency can reprice without remounting the route. */
  price: bigint | (() => bigint);
  payTo: string;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
  network?: string;
  asset?: string;
  publicBaseUrl?: string;
  timeoutMs?: number;
  selfValidate?: boolean;
  replay?: ReplayGuard;
  /** Where to get the x402 resource server (facilitator client). Defaults to the shared Blocky402 one; apps and tests inject their own. */
  resourceServer?: (opts: { network: "hedera:testnet" | "hedera:mainnet"; asset: string }) => Promise<x402ResourceServer>;
  onSale?: OnSale;
  handler: (input: I, info: { payer?: string }) => Promise<O>;
}

const short = (s: string) => s.split("\n")[0]!.slice(0, 240);

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new ServiceError(`seller timed out after ${ms} ms`, 504)), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

/**
 * x402 v2 exact paid route on Hedera (Blocky402).
 * Step order matches Autark: challenge → claim replay → verify → handler → validate → settle → respond.
 *
 * port(paidRoute): from Autark @ b2381c3 — src/x402/paidRoute.ts (Hedera mechanics)
 */
export function paidRoute<I = unknown, O = unknown>(opts: PaidRouteOptions<I, O>) {
  const timeoutMs = opts.timeoutMs ?? 45_000;
  const selfValidate = opts.selfValidate ?? true;
  const network = opts.network ?? "hedera:testnet";
  const asset = opts.asset ?? process.env.PAYMENT_ASSET ?? "0.0.0";
  const replay = opts.replay ?? memoryReplayGuard();

  return async (c: Context) => {
    const started = Date.now();
    const url = new URL(c.req.url);
    const base = (opts.publicBaseUrl ?? process.env.PUBLIC_BASE_URL ?? `${url.protocol}//${url.host}`).replace(/\/$/, "");
    const resourceUrl = base + url.pathname + url.search;

    const rawBody = c.req.method === "GET" ? "" : await c.req.text().catch(() => "");
    let input: unknown;
    if (c.req.method === "GET") input = { ...c.req.query() };
    else {
      try {
        input = JSON.parse(rawBody || "{}");
      } catch {
        input = {};
      }
    }
    const inputCheck = validateInput(opts.inputSchema, input);
    if (!inputCheck.ok) return c.json({ error: `invalid input: ${inputCheck.error}` }, 400);

    const price = typeof opts.price === "function" ? opts.price() : opts.price;
    const server = await (opts.resourceServer ?? getResourceServer)({ network: network as "hedera:testnet", asset });
    const requirements = await server.buildPaymentRequirements({
      scheme: "exact",
      network: network as `${string}:${string}`,
      payTo: opts.payTo,
      price: { amount: price.toString(), asset },
      maxTimeoutSeconds: 120,
    });
    const resource = { url: resourceUrl, description: opts.description, mimeType: "application/json" };

    const challenge = async (error: string, status: 402 = 402) => {
      const pr = await server.createPaymentRequiredResponse(requirements, resource, error);
      c.header("PAYMENT-REQUIRED", encodePaymentRequiredHeader(pr));
      c.header("Cache-Control", "no-store");
      return c.json(pr, status);
    };

    const sigHeader = c.req.header("PAYMENT-SIGNATURE") ?? c.req.header("X-PAYMENT");
    if (!sigHeader) return challenge("PAYMENT-SIGNATURE header is required");

    let payload: PaymentPayload;
    try {
      payload = decodePaymentSignatureHeader(sigHeader);
    } catch {
      return challenge("malformed PAYMENT-SIGNATURE header");
    }

    const matched: PaymentRequirements | undefined = server.findMatchingRequirements(requirements, payload);
    if (!matched) return challenge("payment does not match any accepted requirement");

    const key = replayKey(payload);
    let payer =
      (payload as { accepted?: { payTo?: string } }).accepted === undefined
        ? undefined
        : ((payload.payload as { payer?: string } | undefined)?.payer ??
          (typeof (payload as { accepted?: { extra?: { payer?: string } } }).accepted?.extra?.payer === "string"
            ? (payload as { accepted?: { extra?: { payer?: string } } }).accepted?.extra?.payer
            : undefined));

    if (!replay.claim(key, opts.seller)) {
      opts.onSale?.({
        seller: opts.seller,
        payer,
        amount: "0",
        status: "replay_rejected",
        reason: "authorization already used",
        latencyMs: Date.now() - started,
      });
      return c.json({ error: "payment authorization already used (replay rejected)" }, 409);
    }

    const fail = (status: number, error: string, saleStatus = "failed_not_charged") => {
      replay.release(key);
      opts.onSale?.({ seller: opts.seller, payer, amount: "0", status: saleStatus, reason: error, latencyMs: Date.now() - started });
      return c.json({ error, charged: false }, status as 400);
    };

    try {
      const verified = await server.verifyPayment(payload, matched);
      // Hedera payloads carry only the signed bytes; the facilitator says who pays. Per-payer limits depend on this.
      if (verified.isValid && typeof verified.payer === "string" && verified.payer) payer = verified.payer;
      if (!verified.isValid) {
        replay.release(key);
        return challenge(
          short(`payment verification failed: ${verified.invalidReason ?? "invalid"} ${verified.invalidMessage ?? ""}`.trim()),
        );
      }
    } catch (err: unknown) {
      replay.release(key);
      const e = err as { invalidReason?: string; message?: string };
      return challenge(short(`payment verification failed: ${e?.invalidReason ?? e?.message ?? String(err)}`));
    }

    let output: O;
    try {
      output = await withTimeout(opts.handler(input as I, { payer }), timeoutMs);
    } catch (err: unknown) {
      const e = err as { message?: string };
      const status = err instanceof ServiceError ? err.status : 502;
      return fail(status, short(`service failed, not charged: ${e?.message ?? String(err)}`));
    }

    if (selfValidate) {
      const outCheck = validate(opts.outputSchema, output);
      if (!outCheck.ok) return fail(502, `service produced invalid output, not charged: ${outCheck.error}`);
    }

    let settle: Awaited<ReturnType<typeof server.settlePayment>> | undefined;
    let settleError = "unknown";
    for (const delay of [0, 1500, 3500]) {
      if (delay) await new Promise((r) => setTimeout(r, delay));
      try {
        settle = await server.settlePayment(payload, matched);
        if (settle.success) break;
        settleError = settle.errorReason ?? "unknown";
      } catch (err: unknown) {
        const e = err as { errorReason?: string; message?: string };
        settleError = e?.errorReason ?? e?.message ?? String(err);
      }
      if (/insufficient|expired|valid_before|signature|BUSY/i.test(settleError)) break;
    }

    if (!settle?.success && !key.startsWith("tx:") && !key.startsWith("sig:")) {
      // Mirror fallback: the signed tx may already have landed (e.g. a retry after a lost response). Only count it if
      // it actually paid us: the payer controls the transaction id and could land a different transaction under it.
      try {
        const landed = await findSettledTransfer({
          mirrorUrl: process.env.HEDERA_MIRROR_URL ?? "https://testnet.mirrornode.hedera.com/api/v1",
          transactionId: key,
          payTo: matched.payTo,
          asset: matched.asset,
          minAmount: BigInt(matched.amount),
        });
        if (landed) {
          settle = { success: true, transaction: landed.transaction, network, payer: payer ?? "" } as typeof settle;
        }
      } catch {
        /* mirror unreachable: fall through to settlement failed */
      }
    }

    if (!settle?.success) return fail(402, short(`settlement failed: ${settleError}`), "settle_failed");

    replay.settled(key, settle.transaction);
    opts.onSale?.({
      seller: opts.seller,
      payer: settle.payer ?? payer,
      amount: matched.amount,
      txHash: settle.transaction,
      status: "paid",
      latencyMs: Date.now() - started,
    });
    c.header("PAYMENT-RESPONSE", encodePaymentResponseHeader(settle));
    const bodyText = JSON.stringify(output);
    return c.body(bodyText, 200, { "Content-Type": "application/json" });
  };
}
