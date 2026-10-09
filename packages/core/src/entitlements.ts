/**
 * What each plan can do (principles 7 and 8).
 *
 *  - The paywall gates score-raising DEPTH, never all learning: the free plan
 *    always includes daily practice with the correct answer and a short
 *    explanation after every question.
 *  - Growth features are free on EVERY plan and are not even representable as
 *    gated: `can()` returns true for them before it looks at any plan.
 *  - Hints and power-ups are not sold. They are earned with practice points
 *    (see rewards.ts), so there is no purchasable advantage here.
 *
 * Release 1 plans: Free, Weekly Pass, Exam Season Pass, School Licence.
 * (Teacher accounts are free and not students, so they have no plan here.)
 * Limits are defaults; the API reads overrides from the database (admin CMS).
 */

export type PlanId = "free" | "weekly" | "season" | "school";
export const PLAN_IDS: readonly PlanId[] = ["free", "weekly", "season", "school"];

/** Free on every plan, always. */
export const GROWTH_FEATURES = ["sharing", "challenges", "groups", "leaderboards", "question_of_the_day", "streaks"] as const;
export type GrowthFeature = (typeof GROWTH_FEATURES)[number];

/** Score-raising depth that paid plans unlock. */
export const DEPTH_FEATURES = [
  "full_topic_report",
  "prediction",
  "prediction_trend",
  "full_explanations",
  "revenge_rounds",
  "mistake_bank",
  "unlimited_drills",
  "repeat_mocks",
  "readiness_report",
  "pdf_report",
  "parent_weekly_report",
] as const;
export type DepthFeature = (typeof DEPTH_FEATURES)[number];

export type Feature = GrowthFeature | DepthFeature;

export interface PlanLimits {
  /** Practice questions per Lagos day; null = unlimited. */
  dailyDrillQuestions: number | null;
  /** Full mocks per calendar month (per exam); null = unlimited. */
  mocksPerMonth: number | null;
  /** How many weak topics the report lists; null = all. */
  topicReportTopics: number | null;
  depth: Record<DepthFeature, boolean>;
}

const depth = (on: readonly DepthFeature[]): Record<DepthFeature, boolean> =>
  Object.fromEntries(DEPTH_FEATURES.map((f) => [f, on.includes(f)])) as Record<DepthFeature, boolean>;

const PREMIUM: DepthFeature[] = ["full_topic_report", "prediction", "prediction_trend", "full_explanations", "revenge_rounds", "mistake_bank", "unlimited_drills", "repeat_mocks", "parent_weekly_report"];
/** The readiness report and its PDF are for the Season Pass and School Licence. */
const SEASON: DepthFeature[] = [...PREMIUM, "readiness_report", "pdf_report"];

export const PLAN_LIMITS: Record<PlanId, PlanLimits> = {
  free: { dailyDrillQuestions: 20, mocksPerMonth: 1, topicReportTopics: 3, depth: depth([]) },
  weekly: { dailyDrillQuestions: null, mocksPerMonth: null, topicReportTopics: null, depth: depth(PREMIUM) },
  season: { dailyDrillQuestions: null, mocksPerMonth: null, topicReportTopics: null, depth: depth(SEASON) },
  // A school seat gives the student everything the Season Pass does.
  school: { dailyDrillQuestions: null, mocksPerMonth: null, topicReportTopics: null, depth: depth(SEASON) },
};

/** The free plan must always let a student learn something every day. */
export const MIN_FREE_DAILY_DRILL_QUESTIONS = 5;

export function can(plan: PlanId, feature: Feature, limits: Record<PlanId, PlanLimits> = PLAN_LIMITS): boolean {
  if ((GROWTH_FEATURES as readonly string[]).includes(feature)) return true;
  return limits[plan].depth[feature as DepthFeature];
}

/** The cheapest plan that unlocks a feature - used for honest "what do I need?" prompts. */
export function planToUnlock(feature: DepthFeature, limits: Record<PlanId, PlanLimits> = PLAN_LIMITS): Exclude<PlanId, "free" | "school"> {
  return limits.weekly.depth[feature] ? "weekly" : "season";
}

export interface PersonalSubscription {
  plan: "weekly" | "season";
  status: "active" | "cancelled" | "expired";
  /** Paid access runs until this instant even if cancelled (no auto-renew). */
  expiresAt: Date;
  /** The exam this pass covers; null/undefined = any exam. */
  examId?: string | null;
}

export interface SchoolSeat {
  licenceActive: boolean;
  licenceExpiresAt: Date;
  seatAssigned: boolean;
  /** Parent/school consent for school access to the student's data. */
  consented: boolean;
}

const RANK: Record<PlanId, number> = { free: 0, weekly: 1, season: 2, school: 3 };

/**
 * School seat > Season Pass > Weekly Pass > free. A pass covers one exam, so
 * `examId` says which exam the question is about. Expiry downgrades but never
 * deletes learning data.
 */
export function resolvePlan(
  input: { subscription?: PersonalSubscription | null; subscriptions?: readonly PersonalSubscription[]; schoolSeat?: SchoolSeat | null },
  now: Date,
  examId?: string,
): PlanId {
  const seat = input.schoolSeat;
  if (seat && seat.licenceActive && seat.seatAssigned && seat.consented && seat.licenceExpiresAt > now) return "school";
  const subs = [...(input.subscriptions ?? []), ...(input.subscription ? [input.subscription] : [])];
  let best: PlanId = "free";
  for (const sub of subs) {
    if (sub.status === "expired" || sub.expiresAt <= now) continue;
    if (examId && sub.examId && sub.examId !== examId) continue;
    if (RANK[sub.plan] > RANK[best]) best = sub.plan;
  }
  return best;
}

export interface QuotaDecision {
  allowed: boolean;
  /** Questions that may still be served today; null = unlimited. */
  remaining: number | null;
  /** When the quota is exhausted, upgrade is OFFERED - learning from the free daily set already happened. */
  reason?: "limit_reached";
}

export function drillQuota(plan: PlanId, servedTodayLagos: number, limits: Record<PlanId, PlanLimits> = PLAN_LIMITS): QuotaDecision {
  const limit = limits[plan].dailyDrillQuestions;
  if (limit === null) return { allowed: true, remaining: null };
  const remaining = Math.max(0, limit - servedTodayLagos);
  return remaining > 0 ? { allowed: true, remaining } : { allowed: false, remaining: 0, reason: "limit_reached" };
}

export function mockQuota(plan: PlanId, takenThisMonth: number, limits: Record<PlanId, PlanLimits> = PLAN_LIMITS): QuotaDecision {
  const limit = limits[plan].mocksPerMonth;
  if (limit === null) return { allowed: true, remaining: null };
  const remaining = Math.max(0, limit - takenThisMonth);
  return remaining > 0 ? { allowed: true, remaining } : { allowed: false, remaining: 0, reason: "limit_reached" };
}
