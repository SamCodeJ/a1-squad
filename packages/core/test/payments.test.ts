import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  CouponRecord,
  PLAN_LIMITS,
  limitsProblems,
  mergeLimits,
  patchOverride,
  DEFAULT_MIN_CHARGE_KOBO,
  DEFAULT_PRICES,
  PaymentRecord,
  SCHOOL_MIN_STUDENTS,
  WebhookEvent,
  commissionKobo,
  couponProblem,
  documentNumber,
  formatVoucherCode,
  generateVoucherCode,
  hashVoucherCode,
  naira,
  normaliseVoucherCode,
  parseFlutterwaveEvent,
  parsePaystackEvent,
  quote,
  schoolInvoiceKobo,
  schoolSeatsProblem,
  settle,
  verifyFlutterwaveHash,
  verifyPaystackSignature,
} from "../src";

describe("payments", () => {
  const pending = (over: Partial<PaymentRecord> = {}): PaymentRecord => ({ reference: "ref-1", expectedAmountKobo: 50_000, currency: "NGN", status: "pending", processedEventIds: [], ...over });
  const success = (over: Partial<WebhookEvent> = {}): WebhookEvent => ({ id: "charge.success:1", type: "charge.success", reference: "ref-1", amountKobo: 50_000, currency: "NGN", ...over });

  it("default prices are integer kobo", () => {
    for (const p of Object.values(DEFAULT_PRICES)) expect(Number.isInteger(p.amountKobo)).toBe(true);
    expect(DEFAULT_PRICES.weekly.amountKobo).toBe(naira(500));
  });

  describe("Paystack signature (HMAC-SHA512)", () => {
    const secret = "sk_test_secret";
    const body = JSON.stringify({ event: "charge.success", data: { reference: "ref-1" } });
    const sig = createHmac("sha512", secret).update(body).digest("hex");
    it("accepts a correct signature", () => expect(verifyPaystackSignature(body, sig, secret)).toBe(true));
    it("rejects tampered bodies, wrong secrets, missing or garbage signatures", () => {
      expect(verifyPaystackSignature(body + " ", sig, secret)).toBe(false);
      expect(verifyPaystackSignature(body, sig, "other")).toBe(false);
      expect(verifyPaystackSignature(body, undefined, secret)).toBe(false);
      expect(verifyPaystackSignature(body, "abc", secret)).toBe(false);
      expect(verifyPaystackSignature(body, sig, "")).toBe(false);
    });
  });

  it("Flutterwave's verif-hash must equal the configured secret hash", () => {
    expect(verifyFlutterwaveHash("abc123", "abc123")).toBe(true);
    expect(verifyFlutterwaveHash("abc124", "abc123")).toBe(false);
    expect(verifyFlutterwaveHash(undefined, "abc123")).toBe(false);
    expect(verifyFlutterwaveHash("abc123", "")).toBe(false);
  });

  it("parses Paystack events and ignores others", () => {
    const e = parsePaystackEvent({ event: "charge.success", data: { id: 99, reference: "ref-1", amount: 150000, currency: "ngn" } });
    expect(e).toEqual({ id: "charge.success:99", type: "charge.success", reference: "ref-1", amountKobo: 150000, currency: "NGN", providerId: "99" });
    expect(parsePaystackEvent({ event: "transfer.success", data: { reference: "r", amount: 1 } })).toBeNull();
    expect(parsePaystackEvent({})).toBeNull();
  });

  it("parses Flutterwave events, converting naira to kobo", () => {
    const e = parseFlutterwaveEvent({ event: "charge.completed", data: { id: 7, tx_ref: "ref-1", amount: 500.5, currency: "NGN", status: "successful" } });
    expect(e).toMatchObject({ type: "charge.success", reference: "ref-1", amountKobo: 50050, currency: "NGN", providerId: "7" });
    expect(parseFlutterwaveEvent({ event: "charge.completed", data: { id: 8, tx_ref: "r", amount: 1, currency: "NGN", status: "failed" } })?.type).toBe("charge.failed");
    expect(parseFlutterwaveEvent({ event: "charge.completed", data: { id: 8, tx_ref: "r", amount: 1, currency: "NGN", status: "pending" } })).toBeNull();
    expect(parseFlutterwaveEvent({ event: "transfer.completed", data: {} })).toBeNull();
  });

  it("a verified successful event with the right amount settles the payment", () => {
    const r = settle(pending(), success());
    expect(r.outcome).toBe("granted");
    expect(r.payment.status).toBe("success");
  });

  it("is idempotent: a re-delivered event grants nothing more", () => {
    const first = settle(pending(), success());
    expect(settle(first.payment, success()).outcome).toBe("duplicate");
    // Even with a different event id, a settled payment never grants twice.
    expect(settle(first.payment, success({ id: "charge.success:2" })).outcome).toBe("duplicate");
    // ...and neither does a refunded one.
    expect(settle({ ...first.payment, status: "refunded" }, success({ id: "charge.success:3" })).outcome).toBe("duplicate");
  });

  it("wrong amount or currency grants nothing and flags the payment", () => {
    const short = settle(pending(), success({ amountKobo: 100 }));
    expect(short.outcome).toBe("amount_mismatch");
    expect(short.payment.status).toBe("flagged");
    expect(settle(pending(), success({ currency: "USD" })).outcome).toBe("amount_mismatch");
  });

  it("events for another reference are ignored", () => {
    expect(settle(pending(), success({ reference: "someone-else" })).outcome).toBe("ignored");
  });

  it("a failed event marks failure but never undoes a settled payment", () => {
    expect(settle(pending(), success({ id: "f1", type: "charge.failed" })).payment.status).toBe("failed");
    const settled = settle(pending(), success()).payment;
    expect(settle(settled, success({ id: "f2", type: "charge.failed" })).payment.status).toBe("success");
  });
});

describe("quote", () => {
  const season = { basePriceKobo: naira(6500), today: "2026-10-09" };

  it("charges the list price with nothing applied", () => {
    expect(quote(season)).toMatchObject({ listKobo: naira(6500), netKobo: naira(6500), earlyBirdApplied: false, upgradeCreditKobo: 0 });
  });

  it("applies the early-bird price up to and including its last day", () => {
    const eb = { priceKobo: naira(5000), untilDay: "2026-12-31" };
    expect(quote({ ...season, earlyBird: eb }).netKobo).toBe(naira(5000));
    expect(quote({ ...season, today: "2026-12-31", earlyBird: eb }).earlyBirdApplied).toBe(true);
    expect(quote({ ...season, today: "2027-01-01", earlyBird: eb }).netKobo).toBe(naira(6500));
    // an "early bird" that is not cheaper is ignored
    expect(quote({ ...season, earlyBird: { priceKobo: naira(7000), untilDay: "2026-12-31" } }).netKobo).toBe(naira(6500));
  });

  it("percent and fixed coupons", () => {
    expect(quote({ ...season, coupon: { kind: "percent", value: 10 } }).netKobo).toBe(naira(5850));
    expect(quote({ ...season, coupon: { kind: "fixed", value: naira(1000) } }).netKobo).toBe(naira(5500));
  });

  it("the 25% sibling discount applies, and only the best discount counts (no stacking)", () => {
    const s = quote({ ...season, siblingDiscountPercent: 25 });
    expect(s.discount).toEqual({ source: "sibling", kobo: naira(1625) });
    expect(s.netKobo).toBe(naira(4875));
    const both = quote({ ...season, siblingDiscountPercent: 25, coupon: { kind: "percent", value: 10 } });
    expect(both.discount.source).toBe("sibling");
    expect(both.netKobo).toBe(naira(4875));
    const bigger = quote({ ...season, siblingDiscountPercent: 25, coupon: { kind: "percent", value: 40 } });
    expect(bigger.discount.source).toBe("coupon");
    expect(bigger.netKobo).toBe(naira(3900));
  });

  it("weekly spend is deducted from the Season Pass after discounts", () => {
    const q = quote({ ...season, upgradeCreditKobo: naira(1000) });
    expect(q.upgradeCreditKobo).toBe(naira(1000));
    expect(q.netKobo).toBe(naira(5500));
    expect(quote({ ...season, siblingDiscountPercent: 25, upgradeCreditKobo: naira(1000) }).netKobo).toBe(naira(3875));
  });

  it("credit and discounts can never take the charge below the minimum", () => {
    const q = quote({ ...season, upgradeCreditKobo: naira(100_000) });
    expect(q.netKobo).toBe(DEFAULT_MIN_CHARGE_KOBO);
    expect(q.upgradeCreditKobo).toBe(naira(6500) - DEFAULT_MIN_CHARGE_KOBO);
    expect(quote({ ...season, coupon: { kind: "percent", value: 100 } }).netKobo).toBe(DEFAULT_MIN_CHARGE_KOBO);
    expect(quote({ ...season, coupon: { kind: "fixed", value: naira(99_999) } }).netKobo).toBe(DEFAULT_MIN_CHARGE_KOBO);
  });

  it("a nonsense coupon cannot produce a negative or higher price", () => {
    expect(quote({ ...season, coupon: { kind: "percent", value: -50 } }).netKobo).toBe(naira(6500));
    expect(quote({ ...season, coupon: { kind: "fixed", value: -5 } }).netKobo).toBe(naira(6500));
  });

  it("always yields whole kobo", () => {
    const q = quote({ basePriceKobo: 33_333, today: "2026-10-09", coupon: { kind: "percent", value: 33 } });
    expect(Number.isInteger(q.netKobo)).toBe(true);
  });
});

describe("coupons", () => {
  const base: CouponRecord = { code: "WELCOME", kind: "percent", value: 10, plans: [], examId: null, startsAt: null, endsAt: null, maxRedemptions: null, redeemed: 0, perUserLimit: 1, active: true };
  const ctx = { plan: "season" as const, examId: "UTME", now: new Date("2026-10-09T09:00:00Z"), usedByThisUser: 0 };

  it("accepts a valid coupon", () => expect(couponProblem(base, ctx)).toBeNull());
  it("explains every way a coupon can be refused", () => {
    expect(couponProblem({ ...base, active: false }, ctx)).toBe("inactive");
    expect(couponProblem({ ...base, startsAt: new Date("2026-11-01") }, ctx)).toBe("not_started");
    expect(couponProblem({ ...base, endsAt: new Date("2026-10-01") }, ctx)).toBe("expired");
    expect(couponProblem({ ...base, plans: ["weekly"] }, ctx)).toBe("wrong_plan");
    expect(couponProblem({ ...base, examId: "WASSCE" }, ctx)).toBe("wrong_exam");
    expect(couponProblem({ ...base, maxRedemptions: 5, redeemed: 5 }, ctx)).toBe("used_up");
    expect(couponProblem(base, { ...ctx, usedByThisUser: 1 })).toBe("already_used");
  });
});

describe("vouchers", () => {
  it("generates unambiguous 12-character codes", () => {
    for (let i = 0; i < 200; i++) expect(generateVoucherCode()).toMatch(/^[A-HJKMNP-Z2-9]{12}$/);
  });
  it("is not predictable from a fixed seed alone (uses secure randomness by default)", () => {
    const set = new Set(Array.from({ length: 500 }, () => generateVoucherCode()));
    expect(set.size).toBe(500);
  });
  it("normalises what people type", () => {
    const code = generateVoucherCode(() => 3);
    expect(normaliseVoucherCode(` ${formatVoucherCode(code).toLowerCase()} `)).toBe(code);
    expect(normaliseVoucherCode("short")).toBeNull();
    expect(normaliseVoucherCode("0000-0000-0000")).toBeNull();
  });
  it("hashes with a secret pepper", () => {
    const a = hashVoucherCode("DDDDDDDDDDDD", "pepper-1");
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(a).not.toBe(hashVoucherCode("DDDDDDDDDDDD", "pepper-2"));
    expect(a).not.toBe(hashVoucherCode("DDDDDDDDDDDE", "pepper-1"));
  });
  it("reseller commission is 20% of face value, in whole kobo", () => {
    expect(commissionKobo(naira(6500))).toBe(naira(1300));
    expect(commissionKobo(333)).toBe(67);
  });
});

describe("school licences", () => {
  it("prices per student, per term or per year", () => {
    expect(schoolInvoiceKobo(100, "year")).toBe(naira(300_000));
    expect(schoolInvoiceKobo(100, "term")).toBe(naira(100_000));
    expect(() => schoolInvoiceKobo(0, "year")).toThrow();
  });
  it("enforces the minimum seats unless a pilot waiver is recorded", () => {
    expect(schoolSeatsProblem(SCHOOL_MIN_STUDENTS - 1, false)).toMatch(/at least 50/);
    expect(schoolSeatsProblem(SCHOOL_MIN_STUDENTS, false)).toBeNull();
    expect(schoolSeatsProblem(10, true)).toBeNull();
    expect(schoolSeatsProblem(0, true)).not.toBeNull();
  });
  it("numbers documents", () => expect(documentNumber("INV", 2027, 42)).toBe("INV-2027-000042"));
});

describe("plan limits configuration", () => {
  it("the shipped defaults are valid", () => expect(limitsProblems(PLAN_LIMITS)).toEqual([]));

  it("merges a partial override over the defaults", () => {
    const m = mergeLimits(PLAN_LIMITS, { free: { dailyDrillQuestions: 30, depth: { mistake_bank: true } } });
    expect(m.free.dailyDrillQuestions).toBe(30);
    expect(m.free.mocksPerMonth).toBe(1);
    expect(m.free.depth.mistake_bank).toBe(true);
    expect(m.free.depth.prediction).toBe(false);
    expect(m.season).toEqual(PLAN_LIMITS.season);
    expect(PLAN_LIMITS.free.dailyDrillQuestions).toBe(20); // the defaults are never mutated
  });

  it("null means unlimited and stacks with earlier overrides", () => {
    const stacked = patchOverride({ free: { dailyDrillQuestions: 30 } }, { free: { mocksPerMonth: 3, depth: { mistake_bank: true } } });
    expect(stacked.free).toEqual({ dailyDrillQuestions: 30, mocksPerMonth: 3, depth: { mistake_bank: true } });
    expect(mergeLimits(PLAN_LIMITS, { free: { dailyDrillQuestions: null } }).free.dailyDrillQuestions).toBeNull();
  });

  it("rejects limits that break a product rule", () => {
    const bad = (o: Parameters<typeof mergeLimits>[1]) => limitsProblems(mergeLimits(PLAN_LIMITS, o));
    expect(bad({ free: { dailyDrillQuestions: 4 } })[0]).toMatch(/at least 5/);
    expect(bad({ free: { mocksPerMonth: 0 } })[0]).toMatch(/at least 1 full mock/);
    expect(bad({ weekly: { dailyDrillQuestions: 10 } })).not.toEqual([]); // weekly may not be stingier than free
    expect(bad({ free: { depth: { prediction: true } } , weekly: { depth: { prediction: false } } })).not.toEqual([]);
    expect(bad({ school: { depth: { readiness_report: false } } })).not.toEqual([]); // a school seat is a full Season Pass
    expect(bad({ free: { dailyDrillQuestions: -1 } })).not.toEqual([]);
  });
});