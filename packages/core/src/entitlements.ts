/**
 * What each plan can do (principles 7 and 8).
 *
 *  - The paywall gates score-raising DEPTH, never all learning: the free plan
 *    always includes daily drills with worked solutions.
 *  - Growth features are free on EVERY plan and are not even representable as
 *    gated: `can()` returns true for them before it looks at any plan.
 *  - Hints and power-ups are not sold. They are earned with practice points
 *    (see rewards.ts), so there is no purchasable advantage here.
 */

export type PlanId = "free" | "premium" | "school";

/** Free on every plan, always. */
export const GROWTH_FEATURES = ["sharing", "challenges", "groups", "leaderboards", "question_of_the_day", "streaks"] as const;
export type GrowthFeature = (typeof GROWTH_FEATURES)[number];

/** Score-raising depth that the paid plans unlock. */
export const DEPTH_FEATURES = ["full_topic_report", "prediction_trend", "unlimited_drills", "repeat_mocks", "pdf_report", "parent_weekly_report"] as const;
export type DepthFeature = (typeof DEPTH_FEATURES)[number];

export type Feature = GrowthFeature | DepthFeature;

export interface PlanLimits {
  /** Targeted drill questions per Lagos day; null = unlimited. */
  dailyDrillQuestions: number | null;
  /** Full mocks per calendar month; null = unlimited. */
  mocksPerMonth: number | null;
  /** How many weak topics the report lists in detail; null = all. */
  topicReportTopics: number | null;
  /** Worked solutions are part of learning, so every plan has them. */
  workedSolutions: true;
  depth: Record<DepthFeature, boolean>;
}

const none = (): Record<DepthFeature, boolean> => ({
  full_topic_report: false,
  prediction_trend: false,
  unlimited_drills: false,
  repeat_mocks: false,
  pdf_report: false,
  parent_weekly_report: false,
});
const all = (): Record<DepthFeature, boolean> => ({
  full_topic_report: true,
  prediction_trend: true,
  unlimited_drills: true,
  repeat_mocks: true,
  pdf_report: true,
  parent_weekly_report: true,
});

export const PLAN_LIMITS: Record<PlanId, PlanLimits> = {
  free: {
    dailyDrillQuestions: 10,
    mocksPerMonth: 1,
    topicReportTopics: 3,
    workedSolutions: true,
    depth: none(),
  },
  premium: { dailyDrillQuestions: null, mocksPerMonth: null, topicReportTopics: null, workedSolutions: true, depth: all() },
  // A school seat gives the student everything premium does.
  school: { dailyDrillQuestions: null, mocksPerMonth: null, topicReportTopics: null, workedSolutions: true, depth: all() },
};

/** The free plan must always let a student learn something every day. */
export const MIN_FREE_DAILY_DRILL_QUESTIONS = 5;

export function can(plan: PlanId, feature: Feature): boolean {
  if ((GROWTH_FEATURES as readonly string[]).includes(feature)) return true;
  return PLAN_LIMITS[plan].depth[feature as DepthFeature];
}

export interface PersonalSubscription {
  plan: Exclude<PlanId, "free" | "school">;
  status: "active" | "cancelled" | "expired";
  /** Paid access runs until this instant even if cancelled (no auto-renew). */
  expiresAt: Date;
}

export interface SchoolSeat {
  licenceActive: boolean;
  licenceExpiresAt: Date;
  seatAssigned: boolean;
  /** Parent/school consent for school access to the student's data. */
  consented: boolean;
}

/** School seat > personal subscription > free. Expiry downgrades but never deletes learning data. */
export function resolvePlan(input: { subscription?: PersonalSubscription | null; schoolSeat?: SchoolSeat | null }, now: Date): PlanId {
  const seat = input.schoolSeat;
  if (seat && seat.licenceActive && seat.seatAssigned && seat.consented && seat.licenceExpiresAt > now) return "school";
  const sub = input.subscription;
  if (sub && sub.status !== "expired" && sub.expiresAt > now) return sub.plan;
  return "free";
}

export interface QuotaDecision {
  allowed: boolean;
  /** Questions that may still be served today; null = unlimited. */
  remaining: number | null;
  /** When the quota is exhausted, upgrade is OFFERED - learning from the free daily set already happened. */
  reason?: "limit_reached";
}

export function drillQuota(plan: PlanId, servedTodayLagos: number): QuotaDecision {
  const limit = PLAN_LIMITS[plan].dailyDrillQuestions;
  if (limit === null) return { allowed: true, remaining: null };
  const remaining = Math.max(0, limit - servedTodayLagos);
  return remaining > 0 ? { allowed: true, remaining } : { allowed: false, remaining: 0, reason: "limit_reached" };
}

export function mockQuota(plan: PlanId, takenThisMonth: number): QuotaDecision {
  const limit = PLAN_LIMITS[plan].mocksPerMonth;
  if (limit === null) return { allowed: true, remaining: null };
  const remaining = Math.max(0, limit - takenThisMonth);
  return remaining > 0 ? { allowed: true, remaining } : { allowed: false, remaining: 0, reason: "limit_reached" };
}
