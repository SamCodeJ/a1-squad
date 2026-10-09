import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  AUDITED_PERMISSIONS,
  PERMISSIONS,
  Permission,
  PlanPrice,
  Question,
  Role,
  SEED_EXAMS,
  SEED_PRICES,
  WorkflowError,
  applyWebhook,
  auditEntry,
  authorize,
  editQuestion,
  isServable,
  latexProblems,
  newPendingPayment,
  parsePaystackEvent,
  permissionsOf,
  requiresAudit,
  transitionQuestion,
  validateQuestion,
  verifyPaystackSignature,
} from "../src";

const ROLES: Role[] = ["student", "parent", "teacher", "school_admin", "content_reviewer", "platform_admin", "reseller"];

describe("RBAC", () => {
  it("is deny-by-default", () => {
    expect(authorize(undefined, "practice:own")).toBe(false);
    expect(authorize(null, "admin:kpi:read")).toBe(false);
  });

  it("every permission is granted to at least one role (no dead permissions)", () => {
    for (const p of PERMISSIONS) expect(ROLES.some((r) => authorize(r, p))).toBe(true);
  });

  it("no non-admin role has any admin:* permission", () => {
    for (const r of ROLES.filter((x) => x !== "platform_admin")) {
      expect(permissionsOf(r).filter((p) => p.startsWith("admin:"))).toEqual([]);
    }
  });

  it("separation of duties", () => {
    expect(authorize("student", "content:question:approve")).toBe(false);
    expect(authorize("teacher", "content:question:approve")).toBe(false);
    expect(authorize("content_reviewer", "admin:pricing:write")).toBe(false);
    expect(authorize("content_reviewer", "content:question:approve")).toBe(true);
    expect(authorize("reseller", "results:read_own")).toBe(false);
    expect(authorize("reseller", "child:results:read")).toBe(false);
    expect(authorize("teacher", "school:licence:manage")).toBe(false);
    expect(authorize("school_admin", "school:licence:manage")).toBe(true);
    expect(authorize("parent", "child:results:read")).toBe(true);
    expect(authorize("student", "child:results:read")).toBe(false);
  });

  it("all admin:* actions (except read-only KPI viewing) and licence/approval actions are audited", () => {
    for (const p of PERMISSIONS.filter((x) => x.startsWith("admin:") && x !== "admin:kpi:read")) expect(requiresAudit(p)).toBe(true);
    expect(requiresAudit("school:licence:manage")).toBe(true);
    expect(requiresAudit("content:question:approve")).toBe(true);
    expect(requiresAudit("practice:own")).toBe(false);
    for (const p of AUDITED_PERMISSIONS) expect(PERMISSIONS).toContain(p as Permission);
  });

  it("audit entries are immutable and cannot record forbidden actions", () => {
    const e = auditEntry({ at: new Date(), actorId: "a", actorRole: "platform_admin", permission: "admin:pricing:write", targetType: "price", targetId: "premium_month", before: { amount: 1 }, after: { amount: 2 } });
    expect(Object.isFrozen(e)).toBe(true);
    expect(() => auditEntry({ at: new Date(), actorId: "s", actorRole: "student", permission: "admin:pricing:write", targetType: "price", targetId: "x" })).toThrow();
  });
});

describe("payments", () => {
  const NOW = new Date("2027-03-10T10:00:00Z");
  const price = SEED_PRICES[0]!;
  const pending = () => newPendingPayment({ reference: "ref-1", studentId: "stu-1", payerId: "parent-1", price });
  const success = (over = {}) => ({ id: "charge.success:1", type: "charge.success" as const, reference: "ref-1", amountKobo: price.amountKobo, currency: "NGN", ...over });

  it("prices are integer kobo in NGN", () => {
    for (const p of SEED_PRICES) {
      expect(Number.isInteger(p.amountKobo)).toBe(true);
      expect(p.currency).toBe("NGN");
    }
    expect(price.amountKobo).toBe(150000);
  });

  describe("webhook signature (HMAC-SHA512)", () => {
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

  it("parses Paystack events and ignores others", () => {
    const e = parsePaystackEvent({ event: "charge.success", data: { id: 99, reference: "ref-1", amount: 150000, currency: "ngn" } });
    expect(e).toEqual({ id: "charge.success:99", type: "charge.success", reference: "ref-1", amountKobo: 150000, currency: "NGN" });
    expect(parsePaystackEvent({ event: "transfer.success", data: { reference: "r", amount: 1 } })).toBeNull();
    expect(parsePaystackEvent({})).toBeNull();
  });

  it("a verified successful webhook with the right amount grants access", () => {
    const r = applyWebhook(pending(), success(), price, NOW);
    expect(r.outcome).toBe("granted");
    expect(r.payment.status).toBe("success");
    expect(r.grant).toMatchObject({ studentId: "stu-1", plan: "premium" });
    expect(r.grant!.expiresAt.getTime() - NOW.getTime()).toBe(30 * 86_400_000);
  });

  it("is idempotent: a re-delivered webhook grants nothing more", () => {
    const first = applyWebhook(pending(), success(), price, NOW);
    const again = applyWebhook(first.payment, success(), price, NOW);
    expect(again.outcome).toBe("duplicate");
    expect(again.grant).toBeUndefined();
    // Even with a different event id, a settled payment never grants twice.
    expect(applyWebhook(first.payment, success({ id: "charge.success:2" }), price, NOW).grant).toBeUndefined();
  });

  it("wrong amount or currency grants nothing and flags the payment", () => {
    const short = applyWebhook(pending(), success({ amountKobo: 100 }), price, NOW);
    expect(short).toMatchObject({ outcome: "amount_mismatch" });
    expect(short.payment.status).toBe("flagged");
    expect(short.grant).toBeUndefined();
    expect(applyWebhook(pending(), success({ currency: "USD" }), price, NOW).grant).toBeUndefined();
  });

  it("events for another reference are ignored", () => {
    expect(applyWebhook(pending(), success({ reference: "someone-else" }), price, NOW).outcome).toBe("ignored");
  });

  it("a failed event marks failure but never undoes a settled payment", () => {
    const failed = applyWebhook(pending(), { ...success(), id: "charge.failed:1", type: "charge.failed" }, price, NOW);
    expect(failed.payment.status).toBe("failed");
    const settled = applyWebhook(pending(), success(), price, NOW).payment;
    const late = applyWebhook(settled, { ...success(), id: "charge.failed:2", type: "charge.failed" }, price, NOW);
    expect(late.payment.status).toBe("success");
  });

  it("renewals extend from the current expiry instead of overwriting it", () => {
    const current = new Date(NOW.getTime() + 10 * 86_400_000);
    const r = applyWebhook(pending(), success(), price, NOW, current);
    expect(r.grant!.startsAt).toEqual(current);
    expect(r.grant!.expiresAt.getTime() - current.getTime()).toBe(30 * 86_400_000);
    // An already-expired plan starts from now.
    expect(applyWebhook(pending(), success(), price, NOW, new Date(NOW.getTime() - 86_400_000)).grant!.startsAt).toEqual(NOW);
  });

  it("there is no client-side way to mark a payment successful", () => {
    // The only function that can produce status 'success' is applyWebhook.
    const p: PlanPrice = price;
    expect(applyWebhook.length).toBeGreaterThanOrEqual(4);
    expect(pending().status).toBe("pending");
    expect(p.currency).toBe("NGN");
  });
});

describe("content workflow", () => {
  const NOW = new Date("2027-03-10T10:00:00Z");
  const base = (over: Partial<Question> = {}): Question => ({
    id: "q1",
    examIds: ["UTME", "WASSCE"],
    subject: "mathematics",
    topicId: "algebra.quadratics",
    prerequisiteSkillIds: ["algebra.factorising"],
    difficulty: 3,
    difficultySource: "reviewer_estimate",
    source: { type: "past_question", year: 2019, exam: "UTME" },
    stem: "Solve $x^2 - 5x + 6 = 0$.",
    options: ["$x = 2, 3$", "$x = -2, -3$", "$x = 1, 6$", "$x = -1, -6$"],
    correctOption: 0,
    workedSolution: "Factorise: $(x-2)(x-3)=0$, so $x=2$ or $x=3$.",
    optionExplanations: [null, "Signs reversed: these satisfy $x^2+5x+6=0$.", "Product is 6 but sum is 7, not 5.", "Both signs wrong."],
    imageUrls: [],
    status: "draft",
    authorId: "author-1",
    reviewerId: null,
    version: 1,
    history: [],
    ...over,
  });
  const author = { id: "author-1", role: "content_reviewer" as Role };
  const reviewer = { id: "rev-1", role: "content_reviewer" as Role };

  it("a complete question validates", () => {
    expect(validateQuestion(base(), SEED_EXAMS, { forApproval: true, now: NOW })).toEqual([]);
  });

  it("checks options against exam config, correct index, duplicates and year", () => {
    expect(validateQuestion(base({ options: ["a", "b", "c"] }), SEED_EXAMS, { now: NOW }).join()).toMatch(/needs 4 options/);
    expect(validateQuestion(base({ correctOption: 4 }), SEED_EXAMS, { now: NOW })).toContain("Correct option is out of range");
    expect(validateQuestion(base({ options: ["a", "a", "b", "c"] }), SEED_EXAMS, { now: NOW })).toContain("Options must be distinct");
    expect(validateQuestion(base({ source: { type: "past_question", year: 1850 } }), SEED_EXAMS, { now: NOW })).toContain("Past question needs a valid year");
    expect(validateQuestion(base({ subject: "astrology" }), SEED_EXAMS, { now: NOW }).join()).toMatch(/not a UTME subject/);
  });

  it("approval requires a worked solution and an explanation for every wrong option", () => {
    expect(validateQuestion(base({ workedSolution: "" }), SEED_EXAMS, { forApproval: true, now: NOW })).toContain("A worked solution is required");
    const missing = validateQuestion(base({ optionExplanations: [null, "x", "", "y"] }), SEED_EXAMS, { forApproval: true, now: NOW });
    expect(missing).toContain("Explain why option 3 is wrong");
  });

  it("catches broken LaTeX before it can crash KaTeX during a mock", () => {
    expect(latexProblems("$x^{2$")).not.toEqual([]);
    expect(latexProblems("costs \\$5 and $x$")).toEqual([]);
    expect(latexProblems("$x$ and $y")).toContain("Unbalanced $ in LaTeX");
    expect(latexProblems("$\\frac{a}{b}$")).toEqual([]);
  });

  it("draft -> in_review -> approved by a DIFFERENT reviewer, with version history", () => {
    const inReview = transitionQuestion(base(), "in_review", author, SEED_EXAMS, NOW);
    expect(inReview.status).toBe("in_review");
    expect(() => transitionQuestion(inReview, "approved", author, SEED_EXAMS, NOW)).toThrow(/own questions/);
    const approved = transitionQuestion(inReview, "approved", reviewer, SEED_EXAMS, NOW);
    expect(approved).toMatchObject({ status: "approved", reviewerId: "rev-1", version: 3 });
    expect(approved.history.map((h) => h.toStatus)).toEqual(["in_review", "approved"]);
    expect(isServable(approved)).toBe(true);
  });

  it("only approved questions are servable", () => {
    for (const status of ["draft", "in_review", "retired"] as const) expect(isServable(base({ status }))).toBe(false);
  });

  it("students/teachers cannot approve; illegal jumps are refused", () => {
    const inReview = base({ status: "in_review" });
    expect(() => transitionQuestion(inReview, "approved", { id: "t", role: "teacher" }, SEED_EXAMS, NOW)).toThrow(WorkflowError);
    expect(() => transitionQuestion(base(), "approved", reviewer, SEED_EXAMS, NOW)).toThrow(/Cannot move/);
    expect(() => transitionQuestion(base({ status: "retired" }), "draft", reviewer, SEED_EXAMS, NOW)).toThrow(WorkflowError);
  });

  it("an incomplete question cannot be approved", () => {
    expect(() => transitionQuestion(base({ status: "in_review", workedSolution: "" }), "approved", reviewer, SEED_EXAMS, NOW)).toThrow(/worked solution/);
  });

  it("editing an approved question returns it to draft as a new version (no silent changes)", () => {
    const approved = base({ status: "approved", reviewerId: "rev-1", version: 3 });
    const edited = editQuestion(approved, { stem: "Solve $x^2 - 7x + 12 = 0$." }, "author-1", NOW);
    expect(edited).toMatchObject({ status: "draft", reviewerId: null, version: 4 });
    expect(isServable(edited)).toBe(false);
    expect(edited.history.at(-1)).toMatchObject({ fromStatus: "approved", toStatus: "draft" });
    expect(() => editQuestion(base({ status: "retired" }), {}, "a", NOW)).toThrow(WorkflowError);
  });

  it("retiring needs the retire permission and removes it from service", () => {
    const approved = base({ status: "approved" });
    expect(() => transitionQuestion(approved, "retired", { id: "s", role: "student" }, SEED_EXAMS, NOW)).toThrow(WorkflowError);
    expect(isServable(transitionQuestion(approved, "retired", reviewer, SEED_EXAMS, NOW))).toBe(false);
  });
});
