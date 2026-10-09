import { createHmac, randomInt } from "node:crypto";
import { Kobo, naira } from "./locale";

/**
 * Prices, discounts, coupons, vouchers and school invoices (R1.10). Pure:
 * the API supplies the facts (what the plan costs, who the payer is, what has
 * been redeemed) and the server alone decides the amount charged. A client can
 * never name its own price.
 *
 * All amounts are integer kobo.
 */

export type PurchasablePlan = "weekly" | "season";

// ------------------------------------------------------------ defaults (admin-editable in the database)

export const DEFAULT_PRICES: Record<PurchasablePlan, { name: string; amountKobo: Kobo; durationDays: number | null }> = {
  weekly: { name: "Weekly Pass", amountKobo: naira(500), durationDays: 7 },
  // The Season Pass runs to the season's configured end date, so it has no fixed duration.
  season: { name: "Exam Season Pass", amountKobo: naira(6500), durationDays: null },
};
export const DEFAULT_SCHOOL_PRICE_PER_STUDENT_KOBO = naira(3000);
export const SCHOOL_MIN_STUDENTS = 50;
export const SIBLING_DISCOUNT_PERCENT = 25;
export const DEFAULT_RESELLER_COMMISSION_RATE = 0.2;
/**
 * Upgrade credit and discounts never push a charge below this (a real, minimum-size card payment), so the Season
 * Pass cannot be reached for free by stacking weekly passes and no payment is ever for zero. Editable in the CMS.
 */
export const DEFAULT_MIN_CHARGE_KOBO = naira(100);

// ------------------------------------------------------------ quote

export interface CouponTerms {
  kind: "percent" | "fixed";
  /** percent: 1-100. fixed: kobo. */
  value: number;
}

export interface QuoteInput {
  basePriceKobo: Kobo;
  /** Season Pass only: a cheaper price until `untilDay` (a Lagos day, inclusive). */
  earlyBird?: { priceKobo: Kobo; untilDay: string } | null;
  /** Lagos day of the purchase. */
  today: string;
  coupon?: CouponTerms | null;
  /** Set when a parent is buying for a second (or later) linked child. */
  siblingDiscountPercent?: number | null;
  /** Weekly Pass spending in the same season, available to deduct from the Season Pass. */
  upgradeCreditKobo?: Kobo;
  minChargeKobo?: Kobo;
}

export interface Quote {
  baseKobo: Kobo;
  earlyBirdApplied: boolean;
  /** Price after early-bird, before any discount. */
  listKobo: Kobo;
  /** Only the single best discount applies; discounts do not stack. */
  discount: { source: "coupon" | "sibling" | null; kobo: Kobo };
  upgradeCreditKobo: Kobo;
  /** What the payer is charged. */
  netKobo: Kobo;
  currency: "NGN";
}

const discountOf = (list: Kobo, t: CouponTerms): Kobo => (t.kind === "percent" ? Math.floor((list * Math.min(100, Math.max(0, t.value))) / 100) : Math.min(list, Math.max(0, Math.floor(t.value))));

export function quote(input: QuoteInput): Quote {
  const min = input.minChargeKobo ?? DEFAULT_MIN_CHARGE_KOBO;
  const earlyBirdApplied = !!input.earlyBird && input.today <= input.earlyBird.untilDay && input.earlyBird.priceKobo < input.basePriceKobo;
  const list = earlyBirdApplied ? input.earlyBird!.priceKobo : input.basePriceKobo;

  const coupon = input.coupon ? discountOf(list, input.coupon) : 0;
  const sibling = input.siblingDiscountPercent ? discountOf(list, { kind: "percent", value: input.siblingDiscountPercent }) : 0;
  const discount = coupon === 0 && sibling === 0 ? { source: null, kobo: 0 } : coupon >= sibling ? { source: "coupon" as const, kobo: coupon } : { source: "sibling" as const, kobo: sibling };

  const afterDiscount = list - discount.kobo;
  // a discount may not take the price under the minimum charge either
  const floor = Math.min(list, min);
  const discounted = Math.max(afterDiscount, floor);
  const appliedDiscount = list - discounted;
  const credit = Math.max(0, Math.min(input.upgradeCreditKobo ?? 0, discounted - floor));
  return {
    baseKobo: input.basePriceKobo,
    earlyBirdApplied,
    listKobo: list,
    discount: { source: appliedDiscount > 0 ? discount.source : null, kobo: appliedDiscount },
    upgradeCreditKobo: credit,
    netKobo: discounted - credit,
    currency: "NGN",
  };
}

// ------------------------------------------------------------ coupons

export interface CouponRecord {
  code: string;
  kind: "percent" | "fixed";
  value: number;
  /** Plans it applies to; empty = all. */
  plans: readonly string[];
  /** Exam it applies to; null = any. */
  examId: string | null;
  startsAt: Date | null;
  endsAt: Date | null;
  maxRedemptions: number | null;
  redeemed: number;
  perUserLimit: number;
  active: boolean;
}

export type CouponProblem = "inactive" | "not_started" | "expired" | "wrong_plan" | "wrong_exam" | "used_up" | "already_used";

export function couponProblem(c: CouponRecord, ctx: { plan: PurchasablePlan; examId: string; now: Date; usedByThisUser: number }): CouponProblem | null {
  if (!c.active) return "inactive";
  if (c.startsAt && ctx.now < c.startsAt) return "not_started";
  if (c.endsAt && ctx.now > c.endsAt) return "expired";
  if (c.plans.length > 0 && !c.plans.includes(ctx.plan)) return "wrong_plan";
  if (c.examId && c.examId !== ctx.examId) return "wrong_exam";
  if (c.maxRedemptions !== null && c.redeemed >= c.maxRedemptions) return "used_up";
  if (ctx.usedByThisUser >= c.perUserLimit) return "already_used";
  return null;
}

export const COUPON_MESSAGES: Record<CouponProblem, string> = {
  inactive: "That code is not active.",
  not_started: "That code is not valid yet.",
  expired: "That code has expired.",
  wrong_plan: "That code does not apply to this pass.",
  wrong_exam: "That code does not apply to this exam.",
  used_up: "That code has been fully used.",
  already_used: "You have already used that code.",
};

export const normaliseCouponCode = (s: string) => s.trim().toUpperCase().replace(/\s+/g, "");

// ------------------------------------------------------------ vouchers

/** No 0/O/1/I/L: codes are often read out loud or copied from a printed slip. */
export const VOUCHER_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const VOUCHER_LENGTH = 12;

export function generateVoucherCode(rand: (n: number) => number = (n) => randomInt(n)): string {
  let s = "";
  for (let i = 0; i < VOUCHER_LENGTH; i++) s += VOUCHER_ALPHABET[rand(VOUCHER_ALPHABET.length)];
  return s;
}

export const formatVoucherCode = (code: string) => code.replace(/(.{4})(?=.)/g, "$1-");

/** Accepts what people actually type: lower case, spaces, hyphens. Returns null if it cannot be a code. */
export function normaliseVoucherCode(input: string): string | null {
  const s = input.toUpperCase().replace(/[\s-]/g, "");
  if (s.length !== VOUCHER_LENGTH) return null;
  return [...s].every((ch) => VOUCHER_ALPHABET.includes(ch)) ? s : null;
}

/** Codes are stored as keyed hashes, so a database leak does not leak unredeemed vouchers. */
export function hashVoucherCode(code: string, pepper: string): string {
  return createHmac("sha256", pepper).update(`voucher|${code}`).digest("hex");
}

export function commissionKobo(faceValueKobo: Kobo, rate: number = DEFAULT_RESELLER_COMMISSION_RATE): Kobo {
  return Math.round(faceValueKobo * rate);
}

// ------------------------------------------------------------ school licences

export type BillingCycle = "term" | "year";

/** Per-student annual price; a term is a third of a year. */
export function schoolInvoiceKobo(seats: number, cycle: BillingCycle, pricePerSeatPerYearKobo: Kobo = DEFAULT_SCHOOL_PRICE_PER_STUDENT_KOBO): Kobo {
  if (!Number.isInteger(seats) || seats <= 0) throw new Error("seats must be a positive integer");
  const perSeat = cycle === "year" ? pricePerSeatPerYearKobo : Math.round(pricePerSeatPerYearKobo / 3);
  return seats * perSeat;
}

export function schoolSeatsProblem(seats: number, pilotWaiver: boolean): string | null {
  if (!Number.isInteger(seats) || seats <= 0) return "Seats must be a whole number above zero.";
  if (seats < SCHOOL_MIN_STUDENTS && !pilotWaiver) return `A school licence is for at least ${SCHOOL_MIN_STUDENTS} students.`;
  return null;
}

/** INV-2027-000042 / RCP-2027-000042 */
export function documentNumber(prefix: "INV" | "RCP", year: number, n: number): string {
  return `${prefix}-${year}-${String(n).padStart(6, "0")}`;
}
