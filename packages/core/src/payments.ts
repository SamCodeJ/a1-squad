import { createHmac, timingSafeEqual } from "node:crypto";
import { Kobo } from "./locale";

/**
 * Payments (Paystack and Flutterwave). Webhooks are the SOURCE OF TRUTH:
 *  - A payment becomes `success` only through `settle` after the signature has
 *    been verified. The client redirect/callback can show a "confirming..."
 *    state but can never grant access.
 *  - The paid amount and currency must match what we expected for that
 *    reference; a mismatch grants nothing and flags the payment.
 *  - Processing is idempotent: the same event delivered twice grants once.
 *
 * What a payment is FOR (a pass, a school invoice) and how long access lasts is
 * decided by the API when the payment is created and when it is granted; this
 * module only decides whether money has really arrived.
 */

export type PaymentStatus = "pending" | "success" | "failed" | "flagged" | "refunded" | "partially_refunded";
export type GatewayName = "paystack" | "flutterwave";

export interface PaymentRecord {
  reference: string;
  expectedAmountKobo: Kobo;
  currency: "NGN";
  status: PaymentStatus;
  processedEventIds: string[];
  flagReason?: string;
}

export interface WebhookEvent {
  /** Unique per event; used for idempotency. */
  id: string;
  type: "charge.success" | "charge.failed";
  reference: string;
  amountKobo: Kobo;
  currency: string;
  /** The provider's own transaction id (needed later to refund). */
  providerId?: string;
}

export type WebhookOutcome = "granted" | "duplicate" | "amount_mismatch" | "failed_recorded" | "ignored";

const safeEqual = (a: string, b: string) => {
  const x = Buffer.from(a, "utf8");
  const y = Buffer.from(b, "utf8");
  return x.length === y.length && timingSafeEqual(x, y);
};

/** Verify the `x-paystack-signature` header: HMAC-SHA512 of the RAW body with the secret key. */
export function verifyPaystackSignature(rawBody: string | Buffer, signatureHeader: string | undefined, secretKey: string): boolean {
  if (!signatureHeader || !secretKey) return false;
  const expected = createHmac("sha512", secretKey).update(rawBody).digest("hex");
  return safeEqual(expected, signatureHeader.trim().toLowerCase());
}

/**
 * Flutterwave sends the secret hash you configured, verbatim, in `verif-hash`.
 * (It is a shared secret, not a body signature, so this is compared in constant time and the amount is
 * ALSO re-verified with the API before granting.)
 */
export function verifyFlutterwaveHash(headerValue: string | undefined, secretHash: string): boolean {
  if (!headerValue || !secretHash) return false;
  return safeEqual(headerValue.trim(), secretHash);
}

/** Map a Paystack webhook JSON body to our event, or null if it is not one we handle. */
export function parsePaystackEvent(body: unknown): WebhookEvent | null {
  const b = body as { event?: string; data?: { id?: number | string; reference?: string; amount?: number; currency?: string } };
  if (!b?.data?.reference || typeof b.data.amount !== "number") return null;
  if (b.event !== "charge.success" && b.event !== "charge.failed") return null;
  return {
    id: `${b.event}:${b.data.id ?? b.data.reference}`,
    type: b.event,
    reference: b.data.reference,
    amountKobo: b.data.amount,
    currency: (b.data.currency ?? "").toUpperCase(),
    providerId: b.data.id === undefined ? undefined : String(b.data.id),
  };
}

/** Flutterwave reports amounts in naira (decimal); we work in kobo. */
export function parseFlutterwaveEvent(body: unknown): WebhookEvent | null {
  const b = body as { event?: string; data?: { id?: number | string; tx_ref?: string; amount?: number; currency?: string; status?: string } };
  if (b?.event !== "charge.completed" || !b.data?.tx_ref || typeof b.data.amount !== "number") return null;
  const status = (b.data.status ?? "").toLowerCase();
  if (status !== "successful" && status !== "failed") return null;
  const type = status === "successful" ? "charge.success" : "charge.failed";
  return {
    id: `${type}:${b.data.id ?? b.data.tx_ref}`,
    type,
    reference: b.data.tx_ref,
    amountKobo: Math.round(b.data.amount * 100),
    currency: (b.data.currency ?? "").toUpperCase(),
    providerId: b.data.id === undefined ? undefined : String(b.data.id),
  };
}

export interface SettleResult {
  payment: PaymentRecord;
  outcome: WebhookOutcome;
}

/** The only function that can turn a payment into `success`. Pure and idempotent. */
export function settle(payment: PaymentRecord, event: WebhookEvent): SettleResult {
  if (event.reference !== payment.reference) return { payment, outcome: "ignored" };
  if (payment.processedEventIds.includes(event.id)) return { payment, outcome: "duplicate" };
  const seen = { ...payment, processedEventIds: [...payment.processedEventIds, event.id] };

  // Never downgrade or re-grant a settled payment (including refunded ones).
  if (payment.status === "success" || payment.status === "refunded" || payment.status === "partially_refunded") return { payment: seen, outcome: "duplicate" };

  if (event.type === "charge.failed") return { payment: { ...seen, status: "failed" }, outcome: "failed_recorded" };

  if (event.amountKobo !== payment.expectedAmountKobo || event.currency !== payment.currency) {
    return {
      payment: { ...seen, status: "flagged", flagReason: `Expected ${payment.expectedAmountKobo} ${payment.currency}, got ${event.amountKobo} ${event.currency}` },
      outcome: "amount_mismatch",
    };
  }
  return { payment: { ...seen, status: "success", flagReason: undefined }, outcome: "granted" };
}
