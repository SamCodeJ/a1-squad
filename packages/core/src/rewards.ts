import { lagosDay, lagosDayDiff } from "./locale";

/**
 * Effort rewards (principles 1 and 3): XP / practice points, streaks, hints.
 *
 *  - Rewards are earned by LEARNING actions, never by time spent in the app:
 *    there is no event kind based on minutes, opens or sessions.
 *  - Nothing here is an input to prediction.ts, and prediction.ts imports
 *    nothing from this file.
 *  - Hints are bought with practice points only - no money, no random rewards.
 *  - Hints are impossible in mocks.
 */

export type EffortEvent =
  | { kind: "drill_question"; firstAttempt: boolean; correct: boolean }
  | { kind: "worked_solution_reviewed"; afterWrongAnswer: boolean; firstReviewOfQuestion: boolean }
  | { kind: "drill_completed"; questions: number }
  | { kind: "mock_completed"; serverValidated: boolean }
  | { kind: "question_of_the_day" }
  /** A wrong answer coming back for a revenge round (paid) and answered correctly this time. */
  | { kind: "revenge_review"; correct: boolean };

export const XP_VALUES = {
  drill_question: 2,
  worked_solution_reviewed: 2,
  drill_completed: 10,
  mock_completed: 50,
  question_of_the_day: 5,
  revenge_review: 5,
} as const;

/** Minimum questions for a drill to earn the completion bonus (no 1-question farming). */
export const MIN_DRILL_FOR_BONUS = 10;
/** Stops grinding; effort beyond this still helps learning but not the XP total. */
export const DAILY_XP_CAP = 200;

export function xpFor(ev: EffortEvent): number {
  switch (ev.kind) {
    case "drill_question":
      // XP is for correct answers, and repeating a question you've seen earns nothing - no farming.
      return ev.firstAttempt && ev.correct ? XP_VALUES.drill_question : 0;
    case "worked_solution_reviewed":
      return ev.afterWrongAnswer && ev.firstReviewOfQuestion ? XP_VALUES.worked_solution_reviewed : 0;
    case "drill_completed":
      return ev.questions >= MIN_DRILL_FOR_BONUS ? XP_VALUES.drill_completed : 0;
    case "mock_completed":
      return ev.serverValidated ? XP_VALUES.mock_completed : 0;
    case "question_of_the_day":
      return XP_VALUES.question_of_the_day;
    case "revenge_review":
      return ev.correct ? XP_VALUES.revenge_review : 0;
  }
}

/** The comeback reward: XP doubles for a short while after a student returns. The daily cap still applies. */
export const COMEBACK_XP_MULTIPLIER = 2;

export function awardXp(ev: EffortEvent, earnedTodayLagos: number, multiplier = 1): { awarded: number; capped: boolean } {
  const raw = xpFor(ev) * Math.max(1, multiplier);
  const room = Math.max(0, DAILY_XP_CAP - earnedTodayLagos);
  const awarded = Math.min(raw, room);
  return { awarded, capped: awarded < raw };
}

// ---- Streaks -------------------------------------------------------------

export interface StreakState {
  current: number;
  longest: number;
  /** Lagos calendar day (YYYY-MM-DD) of the last qualifying day. */
  lastDay: string | null;
}

export const EMPTY_STREAK: StreakState = { current: 0, longest: 0, lastDay: null };

/** A day only qualifies once the student has learned (e.g. answered this many first-attempt questions). */
export const STREAK_MIN_QUESTIONS_PER_DAY = 5;

export function dayQualifies(firstAttemptQuestionsToday: number): boolean {
  return firstAttemptQuestionsToday >= STREAK_MIN_QUESTIONS_PER_DAY;
}

/** Call when a day newly qualifies. Idempotent within a Lagos day. */
export function recordQualifyingDay(state: StreakState, at: Date): StreakState {
  const today = lagosDay(at);
  if (state.lastDay === today) return state;
  const gap = state.lastDay === null ? Infinity : lagosDayDiff(state.lastDay, today);
  if (gap < 0) return state; // late-arriving older event; ignore
  const current = gap === 1 ? state.current + 1 : 1;
  return { current, longest: Math.max(state.longest, current), lastDay: today };
}

/** What to show: the streak is alive today and tomorrow (until the day ends), then resets. */
export function visibleStreak(state: StreakState, now: Date): number {
  if (state.lastDay === null) return 0;
  return lagosDayDiff(state.lastDay, lagosDay(now)) <= 1 ? state.current : 0;
}

// ---- Hints ---------------------------------------------------------------

export const HINT_COST_POINTS = 20;
export type PracticeMode = "drill" | "challenge" | "daily" | "mock";

export type HintResult = { ok: true; balance: number } | { ok: false; reason: "not_allowed_in_mock" | "insufficient_points" };

/** The ONLY way to get a hint. There is no money/currency parameter by design. */
export function spendPointsOnHint(balance: number, mode: PracticeMode): HintResult {
  if (mode === "mock") return { ok: false, reason: "not_allowed_in_mock" };
  if (balance < HINT_COST_POINTS) return { ok: false, reason: "insufficient_points" };
  return { ok: true, balance: balance - HINT_COST_POINTS };
}
