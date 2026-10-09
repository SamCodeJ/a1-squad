import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  DAILY_XP_CAP,
  DEPTH_FEATURES,
  EMPTY_STREAK,
  GROWTH_FEATURES,
  HINT_COST_POINTS,
  MIN_FREE_DAILY_DRILL_QUESTIONS,
  PLAN_LIMITS,
  PlanId,
  SchoolSeat,
  awardXp,
  can,
  dayQualifies,
  drillQuota,
  mockQuota,
  recordQualifyingDay,
  resolvePlan,
  spendPointsOnHint,
  visibleStreak,
  xpFor,
} from "../src";

const NOW = new Date("2027-03-10T10:00:00Z");
const future = new Date("2027-12-31T00:00:00Z");
const past = new Date("2027-01-01T00:00:00Z");
const seat = (over: Partial<SchoolSeat> = {}): SchoolSeat => ({ licenceActive: true, licenceExpiresAt: future, seatAssigned: true, consented: true, ...over });

describe("entitlements", () => {
  it.each(["free", "weekly", "season", "school"] as PlanId[])("growth features are free on the %s plan (principle 8)", (plan) => {
    for (const f of GROWTH_FEATURES) expect(can(plan, f)).toBe(true);
  });

  it("the free plan has no depth features; Season and School have all of them; Weekly has all but the readiness report and its PDF", () => {
    for (const f of DEPTH_FEATURES) {
      expect(can("free", f)).toBe(false);
      expect(can("season", f)).toBe(true);
      expect(can("school", f)).toBe(true);
      expect(can("weekly", f)).toBe(f !== "readiness_report" && f !== "pdf_report");
    }
  });

  it("the paywall never removes learning: free users still get daily drills and worked solutions (principle 7)", () => {
    expect(PLAN_LIMITS.free.dailyDrillQuestions).toBeGreaterThanOrEqual(MIN_FREE_DAILY_DRILL_QUESTIONS);
    expect(PLAN_LIMITS.free.dailyDrillQuestions).toBe(20);
    expect(PLAN_LIMITS.free.mocksPerMonth).toBeGreaterThanOrEqual(1);
    expect(drillQuota("free", 0).allowed).toBe(true);
  });

  it("free drill quota is enforced per day; paid plans are unlimited", () => {
    const limit = PLAN_LIMITS.free.dailyDrillQuestions!;
    expect(drillQuota("free", limit - 1)).toEqual({ allowed: true, remaining: 1 });
    expect(drillQuota("free", limit)).toMatchObject({ allowed: false, remaining: 0 });
    expect(drillQuota("season", 10_000)).toEqual({ allowed: true, remaining: null });
  });

  it("free plan gets a monthly diagnostic/repeat mock allowance", () => {
    expect(mockQuota("free", 0).allowed).toBe(true);
    expect(mockQuota("free", 1).allowed).toBe(false);
    expect(mockQuota("season", 12).allowed).toBe(true);
  });

  describe("resolvePlan", () => {
    it("defaults to free", () => expect(resolvePlan({}, NOW)).toBe("free"));
    it("active personal subscription => premium", () => {
      expect(resolvePlan({ subscription: { plan: "season", status: "active", expiresAt: future } }, NOW)).toBe("season");
    });
    it("cancelled-but-paid stays premium until expiry, then drops to free", () => {
      expect(resolvePlan({ subscription: { plan: "season", status: "cancelled", expiresAt: future } }, NOW)).toBe("season");
      expect(resolvePlan({ subscription: { plan: "season", status: "cancelled", expiresAt: past } }, NOW)).toBe("free");
    });
    it("expired subscription => free", () => {
      expect(resolvePlan({ subscription: { plan: "season", status: "expired", expiresAt: future } }, NOW)).toBe("free");
    });
    it("school seat => school, only with active licence, assigned seat and consent", () => {
      expect(resolvePlan({ schoolSeat: seat() }, NOW)).toBe("school");
      expect(resolvePlan({ schoolSeat: seat({ licenceActive: false }) }, NOW)).toBe("free");
      expect(resolvePlan({ schoolSeat: seat({ seatAssigned: false }) }, NOW)).toBe("free");
      expect(resolvePlan({ schoolSeat: seat({ consented: false }) }, NOW)).toBe("free");
      expect(resolvePlan({ schoolSeat: seat({ licenceExpiresAt: past }) }, NOW)).toBe("free");
    });
    it("a lapsed school seat falls back to a personal subscription", () => {
      expect(resolvePlan({ schoolSeat: seat({ licenceExpiresAt: past }), subscription: { plan: "season", status: "active", expiresAt: future } }, NOW)).toBe("season");
    });
  });
});

describe("rewards reward effort, not time (principles 1 and 3)", () => {
  it("XP is only defined for learning actions", () => {
    const src = readFileSync(join(__dirname, "..", "src", "rewards.ts"), "utf8");
    const kinds = [...src.matchAll(/kind: "([a-z_]+)"/g)].map((m) => m[1]);
    expect(kinds.sort()).toEqual(["drill_completed", "drill_question", "mock_completed", "question_of_the_day", "revenge_review", "worked_solution_reviewed"]);
    expect(kinds.join(" ")).not.toMatch(/time|minute|session|open|login|ad_/);
  });

  it("repeating a question you've already attempted earns nothing (no farming)", () => {
    expect(xpFor({ kind: "drill_question", firstAttempt: true, correct: true })).toBeGreaterThan(0);
    expect(xpFor({ kind: "drill_question", firstAttempt: true, correct: false })).toBe(0);
    expect(xpFor({ kind: "drill_question", firstAttempt: false, correct: true })).toBe(0);
    expect(xpFor({ kind: "revenge_review", correct: true })).toBe(5);
    expect(xpFor({ kind: "revenge_review", correct: false })).toBe(0);
  });

  it("completion bonus needs a real drill; unvalidated mocks earn nothing", () => {
    expect(xpFor({ kind: "drill_completed", questions: 1 })).toBe(0);
    expect(xpFor({ kind: "drill_completed", questions: 10 })).toBeGreaterThan(0);
    expect(xpFor({ kind: "mock_completed", serverValidated: false })).toBe(0);
    expect(xpFor({ kind: "mock_completed", serverValidated: true })).toBeGreaterThan(0);
  });

  it("reviewing a worked solution after a wrong answer is rewarded once", () => {
    expect(xpFor({ kind: "worked_solution_reviewed", afterWrongAnswer: true, firstReviewOfQuestion: true })).toBeGreaterThan(0);
    expect(xpFor({ kind: "worked_solution_reviewed", afterWrongAnswer: true, firstReviewOfQuestion: false })).toBe(0);
    expect(xpFor({ kind: "worked_solution_reviewed", afterWrongAnswer: false, firstReviewOfQuestion: true })).toBe(0);
  });

  it("daily XP is capped", () => {
    expect(awardXp({ kind: "mock_completed", serverValidated: true }, DAILY_XP_CAP - 10)).toEqual({ awarded: 10, capped: true });
    expect(awardXp({ kind: "mock_completed", serverValidated: true }, DAILY_XP_CAP)).toEqual({ awarded: 0, capped: true });
    expect(awardXp({ kind: "question_of_the_day" }, 0).capped).toBe(false);
  });
});

describe("streaks use Africa/Lagos days and need real learning", () => {
  const at = (iso: string) => new Date(iso);

  it("opening the app is not enough: a day qualifies only after answering enough questions", () => {
    expect(dayQualifies(0)).toBe(false);
    expect(dayQualifies(4)).toBe(false);
    expect(dayQualifies(5)).toBe(true);
  });

  it("consecutive Lagos days build the streak; the same day is idempotent", () => {
    let s = recordQualifyingDay(EMPTY_STREAK, at("2027-03-10T08:00:00Z"));
    s = recordQualifyingDay(s, at("2027-03-10T15:00:00Z"));
    expect(s.current).toBe(1);
    s = recordQualifyingDay(s, at("2027-03-11T08:00:00Z"));
    s = recordQualifyingDay(s, at("2027-03-12T08:00:00Z"));
    expect(s).toMatchObject({ current: 3, longest: 3 });
  });

  it("23:30 UTC is already the next day in Lagos", () => {
    let s = recordQualifyingDay(EMPTY_STREAK, at("2027-03-10T12:00:00Z"));
    s = recordQualifyingDay(s, at("2027-03-10T23:30:00Z")); // = 00:30 on 11 March in Lagos
    expect(s.current).toBe(2);
  });

  it("a missed day resets to 1 but keeps the longest", () => {
    let s = recordQualifyingDay(EMPTY_STREAK, at("2027-03-10T12:00:00Z"));
    s = recordQualifyingDay(s, at("2027-03-11T12:00:00Z"));
    s = recordQualifyingDay(s, at("2027-03-14T12:00:00Z"));
    expect(s).toMatchObject({ current: 1, longest: 2 });
  });

  it("the displayed streak survives until the end of the next day, then shows 0", () => {
    const s = recordQualifyingDay(EMPTY_STREAK, at("2027-03-10T12:00:00Z"));
    expect(visibleStreak(s, at("2027-03-10T20:00:00Z"))).toBe(1);
    expect(visibleStreak(s, at("2027-03-11T20:00:00Z"))).toBe(1);
    expect(visibleStreak(s, at("2027-03-12T08:00:00Z"))).toBe(0);
    expect(visibleStreak(EMPTY_STREAK, NOW)).toBe(0);
  });
});

describe("hints are earned, never bought, and never in mocks (principle 3)", () => {
  it("spend practice points on a hint in practice", () => {
    expect(spendPointsOnHint(HINT_COST_POINTS, "drill")).toEqual({ ok: true, balance: 0 });
    expect(spendPointsOnHint(HINT_COST_POINTS - 1, "drill")).toEqual({ ok: false, reason: "insufficient_points" });
  });
  it("impossible in a mock regardless of balance", () => {
    expect(spendPointsOnHint(10_000, "mock")).toEqual({ ok: false, reason: "not_allowed_in_mock" });
  });
  it("there is no money-based path to a hint", () => {
    expect(spendPointsOnHint.length).toBe(2); // (balance, mode) only
  });
});
