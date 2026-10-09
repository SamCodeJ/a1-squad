/**
 * Brand voice: encouraging, energetic, Nigerian, never mocking. We speak to
 * students as capable people aiming for A1, and celebrate improvement, not just
 * top scores. Keep copy here (not scattered in screens) so tone is reviewable
 * and testable.
 */

/** Words/phrases that must never appear in student-facing copy. */
export const BANNED_TONE_PATTERNS: RegExp[] = [
  /\bstupid\b/i, /\bdumb\b/i, /\bidiot/i, /\buseless\b/i, /\blazy\b/i, /\bhopeless\b/i, /\bpathetic\b/i,
  /\bloser\b/i, /\bfailure\b/i, /\byou failed\b/i, /\bbad student/i, /\bpoor performance\b/i, /\bshame\b/i,
];

export interface ResultContext {
  /** Percentage (0-100) on this mock/drill. */
  percent: number;
  /** Percentage on the previous comparable attempt, if any. */
  previousPercent?: number;
}

export function resultHeadline(ctx: ResultContext): string {
  const { percent, previousPercent } = ctx;
  if (previousPercent === undefined) {
    return percent >= 70
      ? "Strong start! Now we know exactly what to sharpen."
      : "Good start! Now we know exactly where the marks are hiding.";
  }
  const delta = Math.round(percent - previousPercent);
  if (delta > 0) return `You moved up ${delta} point${delta === 1 ? "" : "s"}. That is real progress. Keep going!`;
  if (delta === 0) return "Steady. Hold this level, then push the weak topics to move up.";
  return "That one was tougher. Your weak spots are clear now, and fixing them is how you climb back.";
}

export function streakMessage(days: number): string {
  if (days <= 0) return "Do one drill today and start your streak.";
  if (days === 1) return "Day 1 done. Come back tomorrow to keep it going!";
  if (days % 7 === 0) return `${days} days in a row! You earned a streak freeze.`;
  return `${days}-day streak. Keep the fire going!`;
}

export function comebackMessage(): string {
  return "Welcome back! Double XP today. Pick up where you stopped.";
}

export function paywallMessage(): string {
  return "Unlock your full report to see every topic that is costing you marks.";
}

/** Required wording wherever a predicted score is shown (also exported from prediction.ts). */
export const PREDICTION_NOTE_TEXT = "Your predicted score shows where you are now, not a guarantee.";

export function readinessMessage(level: "ready" | "ready_with_work" | "high_risk"): string {
  switch (level) {
    case "ready":
      return "You are on track. Keep practising to stay sharp.";
    case "ready_with_work":
      return "You are close. Work on these topics to get there.";
    case "high_risk":
      return "There is time, and there is a plan. Start with the topics below today.";
  }
}

export function isOnBrandTone(text: string): boolean {
  return !BANNED_TONE_PATTERNS.some((p) => p.test(text));
}
