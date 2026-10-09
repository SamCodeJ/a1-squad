import { createHmac, timingSafeEqual } from "node:crypto";
import { Kobo, naira } from "./locale";
import { PlanId } from "./entitlements";

/**
 * Payments (Paystack/Flutterwave). Webhooks are the SOURCE OF TRUTH:
 *  - A payment becomes `success` only through `applyWebhook` after the
 *    signature has been verified. The client redirect/callback can show a
 *    "confirming..." state but can never grant access.
 *  - The paid amount and currency must match what we expected for that
 *    reference; a mismatch grants nothing and flags the payment.
 *  - Processing is idempotent: the same event delivered twice grants once.
 */

export interface PlanPrice {
  id: string;
  plan: Exclude<PlanId, "free" | "school">;
  label: string;
  amountKobo: Kobo;
  currency: "NGN";
  durationDays: number;
}

/**
 * Placeholder prices so staging works. Real prices live in the database and are
 * edited by platform admins (permission admin:pricing:write). [CONFIRM] with Readefined.
 */
export const SEED_PRICES: PlanPrice[] = [
  { id: "premium_month", plan: "premium", label: "Premium - 1 month", amountKobo: naira(1500), currency: "NGN", durationDays: 30 },
  { id: "premium_term", plan: "premium", label: "Premium - 1 term (3 months)", amountKobo: naira(3500), currency: "NGN", durationDays: 90 },
  { id: "premium_exam_season", plan: "premium", label: "Premium - exam season (6 months)", amountKobo: naira(6000), currency: "NGN", durationDays: 180 },
];

export type PaymentStatus = "pending" | "success" | "failed" | "flagged";

export interface PaymentRecord {
  reference: string;
  /** Student who receives access (often paid by a parent). */
  studentId: string;
  payerId: string;
  priceId: string;
  expectedAmountKobo: Kobo;
  currency: "NGN";
  status: PaymentStatus;
  processedEventIds: string[];
  flagReason?: string;
}

export interface WebhookEvent {
  /** Unique per delivery-independent event; used for idempotency. */
  id: string;
  type: "charge.success" | "charge.failed";
  reference: string;
  amountKobo: Kobo;
  currency: string;
}

export interface AccessGrant {
  studentId: string;
  plan: PlanPrice["plan"];
  startsAt: Date;
  expiresAt: Date;
}

export type WebhookOutcome = "granted" | "duplicate" | "amount_mismatch" | "failed_recorded" | "ignored";

/** Verify the `x-paystack-signature` header: HMAC-SHA512 of the RAW body with the secret key. */
export function verifyPaystackSignature(rawBody: string | Buffer, signatureHeader: string | undefined, secretKey: string): boolean {
  if (!signatureHeader || !secretKey) return false;
  const expected = createHmac("sha512", secretKey).update(rawBody).digest("hex");
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(signatureHeader.trim().toLowerCase(), "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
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
  };
}

export function newPendingPayment(args: { reference: string; studentId: string; payerId: string; price: PlanPrice }): PaymentRecord {
  return {
    reference: args.reference,
    studentId: args.studentId,
    payerId: args.payerId,
    priceId: args.price.id,
    expectedAmountKobo: args.price.amountKobo,
    currency: args.price.currency,
    status: "pending",
    processedEventIds: [],
  };
}

export interface WebhookResult {
  payment: PaymentRecord;
  outcome: WebhookOutcome;
  grant?: AccessGrant;
}

/**
 * @param currentExpiry the student's existing paid-access expiry, so renewals
 *                      extend rather than overwrite.
 */
export function applyWebhook(payment: PaymentRecord, event: WebhookEvent, price: PlanPrice, now: Date, currentExpiry?: Date | null): WebhookResult {
  if (event.reference !== payment.reference || price.id !== payment.priceId) return { payment, outcome: "ignored" };
  if (payment.processedEventIds.includes(event.id)) return { payment, outcome: "duplicate" };
  const seen = { ...payment, processedEventIds: [...payment.processedEventIds, event.id] };

  // Never downgrade a settled payment.
  if (payment.status === "success") return { payment: seen, outcome: "duplicate" };

  if (event.type === "charge.failed") {
    return { payment: { ...seen, status: "failed" }, outcome: "failed_recorded" };
  }

  if (event.amountKobo !== payment.expectedAmountKobo || event.currency !== payment.currency) {
    return {
      payment: { ...seen, status: "flagged", flagReason: `Expected ${payment.expectedAmountKobo} ${payment.currency}, got ${event.amountKobo} ${event.currency}` },
      outcome: "amount_mismatch",
    };
  }

  const startsAt = currentExpiry && currentExpiry > now ? currentExpiry : now;
  const expiresAt = new Date(startsAt.getTime() + price.durationDays * 86_400_000);
  return {
    payment: { ...seen, status: "success", flagReason: undefined },
    outcome: "granted",
    grant: { studentId: payment.studentId, plan: price.plan, startsAt, expiresAt },
  };
}
