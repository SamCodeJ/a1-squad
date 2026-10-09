import { DEPTH_FEATURES, DepthFeature, MIN_FREE_DAILY_DRILL_QUESTIONS, PLAN_IDS, PLAN_LIMITS, PlanId, PlanLimits } from "./entitlements";

/**
 * Admin-editable plan limits (R1.10: "limits configurable"). The CMS stores a PARTIAL override per plan;
 * `mergeLimits` lays it over the defaults and `limitsProblems` refuses any combination that would break
 * a product rule. Growth features (sharing, challenges, groups, leaderboards, QotD, streaks) are not in
 * this structure at all, so they cannot be paywalled by configuration.
 */

export interface PlanLimitsOverride {
  dailyDrillQuestions?: number | null;
  mocksPerMonth?: number | null;
  topicReportTopics?: number | null;
  depth?: Partial<Record<DepthFeature, boolean>>;
}
export type LimitsOverride = Partial<Record<PlanId, PlanLimitsOverride>>;

export function mergeLimits(base: Record<PlanId, PlanLimits> = PLAN_LIMITS, override: LimitsOverride = {}): Record<PlanId, PlanLimits> {
  const out = {} as Record<PlanId, PlanLimits>;
  for (const id of PLAN_IDS) {
    const o = override[id] ?? {};
    out[id] = {
      dailyDrillQuestions: o.dailyDrillQuestions !== undefined ? o.dailyDrillQuestions : base[id].dailyDrillQuestions,
      mocksPerMonth: o.mocksPerMonth !== undefined ? o.mocksPerMonth : base[id].mocksPerMonth,
      topicReportTopics: o.topicReportTopics !== undefined ? o.topicReportTopics : base[id].topicReportTopics,
      depth: { ...base[id].depth, ...(o.depth ?? {}) },
    };
  }
  return out;
}

/** Stack a new patch on an existing stored override (per-plan, per-field). */
export function patchOverride(existing: LimitsOverride, patch: LimitsOverride): LimitsOverride {
  const out: LimitsOverride = { ...existing };
  for (const id of PLAN_IDS) {
    const p = patch[id];
    if (!p) continue;
    const e = out[id] ?? {};
    out[id] = { ...e, ...p, ...(p.depth || e.depth ? { depth: { ...(e.depth ?? {}), ...(p.depth ?? {}) } } : {}) };
  }
  return out;
}

const RANK: PlanId[] = ["free", "weekly", "season", "school"];

/** Plain-language reasons the limits are not acceptable. Empty = fine. */
export function limitsProblems(limits: Record<PlanId, PlanLimits>): string[] {
  const problems: string[] = [];
  const free = limits.free;
  if (free.dailyDrillQuestions !== null && free.dailyDrillQuestions < MIN_FREE_DAILY_DRILL_QUESTIONS) {
    problems.push(`Free students must get at least ${MIN_FREE_DAILY_DRILL_QUESTIONS} practice questions a day.`);
  }
  if (free.mocksPerMonth !== null && free.mocksPerMonth < 1) problems.push("Free students must get at least 1 full mock a month.");
  if (free.topicReportTopics !== null && free.topicReportTopics < 1) problems.push("Free reports must list at least 1 weak topic.");
  for (const id of PLAN_IDS) {
    for (const k of ["dailyDrillQuestions", "mocksPerMonth", "topicReportTopics"] as const) {
      const v = limits[id][k];
      if (v !== null && (!Number.isInteger(v) || v < 0)) problems.push(`${id}.${k} must be a whole number or unlimited.`);
    }
  }
  // a higher plan never gives less than a lower one
  for (let i = 1; i < RANK.length; i++) {
    const lo = limits[RANK[i - 1]!];
    const hi = limits[RANK[i]!];
    for (const k of ["dailyDrillQuestions", "mocksPerMonth", "topicReportTopics"] as const) {
      const a = lo[k];
      const b = hi[k];
      if (b !== null && (a === null || b < a)) problems.push(`${RANK[i]} must not allow less than ${RANK[i - 1]} for ${k}.`);
    }
    for (const f of DEPTH_FEATURES) if (lo.depth[f] && !hi.depth[f]) problems.push(`${RANK[i]} must include ${f} because ${RANK[i - 1]} does.`);
  }
  // a school seat is a full Season Pass
  for (const f of DEPTH_FEATURES) if (limits.season.depth[f] && !limits.school.depth[f]) problems.push(`school must include ${f}.`);
  return problems;
}
