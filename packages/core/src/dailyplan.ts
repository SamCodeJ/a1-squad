/**
 * Daily plan (R1.5): drills on the topics losing the most marks, sized to the
 * time the student said they have. Pure and deterministic.
 */

export interface PlanTopic {
  topicId: string;
  subject: string;
  /** Marks the student could realistically win back here (from first-attempt answers and mocks). 0 for topics never attempted. */
  marksRecoverable: number;
  attempted: number;
  /** Questions already done in this topic today (to vary the day's work). */
  practisedToday: number;
  /** Relative syllabus weight, used to order topics the student has not started. */
  syllabusWeight?: number;
}

export interface DailyPlanItem {
  kind: "revenge" | "topic";
  topicId?: string;
  subject?: string;
  count: number;
  reason: "revenge_due" | "losing_marks" | "not_started";
}

export interface DailyPlan {
  totalQuestions: number;
  estimatedMinutes: number;
  items: DailyPlanItem[];
}

export interface DailyPlanInput {
  dailyMinutes: number | null;
  topics: readonly PlanTopic[];
  /** Revenge questions due today (only counted when the plan includes revenge rounds). */
  revengeDue: number;
  revengeAllowed: boolean;
  /** Free-plan questions left today; null = unlimited. */
  quotaRemaining: number | null;
}

export const SECONDS_PER_QUESTION = 75;
export const DEFAULT_DAILY_MINUTES = 20;
export const MIN_PLAN_QUESTIONS = 5;
export const MAX_PLAN_QUESTIONS = 40;
/** A drill is never shorter than this (matches the session rules). */
export const MIN_ITEM_QUESTIONS = 5;
const MAX_TOPICS = 4;

export function planBudget(dailyMinutes: number | null): number {
  const minutes = dailyMinutes && dailyMinutes > 0 ? dailyMinutes : DEFAULT_DAILY_MINUTES;
  return Math.min(MAX_PLAN_QUESTIONS, Math.max(MIN_PLAN_QUESTIONS, Math.floor((minutes * 60) / SECONDS_PER_QUESTION)));
}

export function buildDailyPlan(input: DailyPlanInput): DailyPlan {
  let budget = planBudget(input.dailyMinutes);
  if (input.quotaRemaining !== null) budget = Math.min(budget, Math.max(0, input.quotaRemaining));
  const items: DailyPlanItem[] = [];

  // Revenge comes first: it is small, scheduled and time-sensitive. At most 40% of the day.
  if (input.revengeAllowed && input.revengeDue > 0 && budget >= 1) {
    const count = Math.min(input.revengeDue, Math.max(1, Math.ceil(budget * 0.4)), budget);
    items.push({ kind: "revenge", count, reason: "revenge_due" });
    budget -= count;
  }

  if (budget >= MIN_ITEM_QUESTIONS) {
    // rank: topics costing marks first, then topics never started by syllabus weight
    const weakness = (t: PlanTopic) => t.marksRecoverable * (t.practisedToday > 0 ? 0.5 : 1);
    const weak = input.topics.filter((t) => t.marksRecoverable > 0).sort((a, b) => weakness(b) - weakness(a) || a.topicId.localeCompare(b.topicId));
    const fresh = input.topics.filter((t) => t.attempted === 0 && t.marksRecoverable <= 0).sort((a, b) => (b.syllabusWeight ?? 1) - (a.syllabusWeight ?? 1) || a.topicId.localeCompare(b.topicId));
    const slots = Math.max(1, Math.min(MAX_TOPICS, Math.floor(budget / MIN_ITEM_QUESTIONS)));
    const chosen: { t: PlanTopic; weight: number; reason: DailyPlanItem["reason"] }[] = weak.slice(0, slots).map((t) => ({ t, weight: weakness(t), reason: "losing_marks" as const }));
    if (chosen.length < slots) {
      // a new student (or one who has cleared their weak topics) is pointed at topics not yet tried
      const avg = chosen.length ? chosen.reduce((a, c) => a + c.weight, 0) / chosen.length : 1;
      for (const t of fresh.slice(0, slots - chosen.length)) chosen.push({ t, weight: avg, reason: "not_started" });
    }
    if (chosen.length > 0) {
      const base = MIN_ITEM_QUESTIONS;
      let spare = budget - base * chosen.length;
      const totalWeight = chosen.reduce((a, c) => a + c.weight, 0) || chosen.length;
      const counts = chosen.map((c) => base + Math.floor((spare * (c.weight || 1)) / totalWeight));
      spare = budget - counts.reduce((a, n) => a + n, 0);
      for (let i = 0; spare > 0; i = (i + 1) % counts.length, spare--) counts[i]!++;
      chosen.forEach((c, i) => items.push({ kind: "topic", topicId: c.t.topicId, subject: c.t.subject, count: Math.min(30, counts[i]!), reason: c.reason }));
    }
  }

  const totalQuestions = items.reduce((a, i) => a + i.count, 0);
  return { totalQuestions, estimatedMinutes: Math.round((totalQuestions * SECONDS_PER_QUESTION) / 60), items };
}
