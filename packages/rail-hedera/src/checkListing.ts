import type { PaymentRequired, PaymentRequirements } from "@x402/core/types";
import type { PaidService } from "./types.js";

export type ListingCheck = { ok: true; accept: PaymentRequirements } | { ok: false; reason: string };

/**
 * Only sign a 402 whose terms match the listing (or ask for less).
 * Hedera adaptation of Autark checkAgainstListing — no EIP-3009 / Base USDC rules.
 *
 * port(priceCheck): from Autark @ b2381c3 — src/x402/safePayer.ts checkAgainstListing
 */
export function checkAgainstListing(service: PaidService, pr: PaymentRequired): ListingCheck {
  if (!pr || typeof pr !== "object") return { ok: false, reason: "402 body is not a payment request" };
  if (pr.x402Version !== 2) return { ok: false, reason: `unsupported x402Version ${pr.x402Version}` };
  if (pr.accepts !== undefined && !Array.isArray(pr.accepts)) return { ok: false, reason: "402 accepts is not a list" };
  const accepts = pr.accepts ?? [];
  if (!accepts.length) return { ok: false, reason: "402 lists no payment options" };

  const listed = BigInt(service.price);
  const problems: string[] = [];

  for (const a of accepts) {
    const missing =
      !a || typeof a !== "object"
        ? ["the option itself"]
        : (["scheme", "network", "asset", "payTo", "amount"] as const).filter((k) => typeof a[k] !== "string");
    if (missing.length) {
      problems.push(`payment option is missing ${missing.join(", ")}`);
      continue;
    }

    const p: string[] = [];
    if (a.scheme !== "exact") p.push(`scheme ${a.scheme} is not "exact"`);
    if (a.network !== service.network) p.push(`network ${a.network} differs from listed ${service.network}`);
    if (a.asset !== service.asset) p.push(`asset ${a.asset} differs from listed ${service.asset}`);
    if (a.payTo !== service.payTo) p.push(`payTo ${a.payTo} differs from listed ${service.payTo}`);

    const amount = /^\d+$/.test(a.amount) ? BigInt(a.amount) : -1n;
    if (amount < 0n) p.push(`amount ${a.amount} is not a valid integer`);
    else if (amount > listed) {
      const ratio = Number(amount) / Number(listed);
      p.push(
        `asked ${amount} units, ${ratio >= 2 ? ratio.toFixed(ratio % 1 ? 1 : 0) + "x" : "more than"} the listed ${listed}`,
      );
    }
    if (!(a.maxTimeoutSeconds > 0 && a.maxTimeoutSeconds <= 3600)) {
      p.push(`unreasonable maxTimeoutSeconds ${a.maxTimeoutSeconds}`);
    }

    const feePayer = (a.extra as { feePayer?: unknown } | undefined)?.feePayer;
    if (feePayer !== undefined && typeof feePayer !== "string") p.push("extra.feePayer must be a string");

    if (!p.length) return { ok: true, accept: a };
    problems.push(p.join(", "));
  }

  return { ok: false, reason: problems[0] ?? "no acceptable payment option" };
}
