import type { Theme } from "./tokens";

/**
 * Never rely on colour alone to show meaning. Every semantic state is a
 * triple of colour + icon + text label, so colour-blind students (and phones
 * washed out by sunlight) still get the message.
 *
 * `success` and `error` colours are reserved for these meanings only:
 * correct/wrong answers and ready/at-risk. A test checks no other state uses them.
 */

export type IconName = "check" | "cross" | "dash" | "flag" | "check-circle" | "alert" | "warning";

export interface SemanticDisplay {
  icon: IconName;
  /** Visible text, also used as the screen-reader label. */
  label: string;
  /** Token for the FILL (badge/background). Text on it uses the matching `on*` token. */
  fill: keyof Theme;
  onFill: keyof Theme;
  /** Token for text/icon drawn directly on a screen or card. */
  text: keyof Theme;
}

export type AnswerState = "correct" | "wrong" | "unanswered" | "flagged";

export const answerDisplay: Record<AnswerState, SemanticDisplay> = {
  correct: { icon: "check", label: "Correct", fill: "success", onFill: "onSuccess", text: "successText" },
  wrong: { icon: "cross", label: "Wrong", fill: "error", onFill: "onError", text: "errorText" },
  unanswered: { icon: "dash", label: "Not answered", fill: "surface", onFill: "textPrimary", text: "textSecondary" },
  flagged: { icon: "flag", label: "Flagged for review", fill: "surface", onFill: "textPrimary", text: "textPrimary" },
};

export type ReadinessLevel = "ready" | "ready_with_work" | "high_risk";

export const readinessDisplay: Record<ReadinessLevel, SemanticDisplay> = {
  ready: { icon: "check-circle", label: "Ready", fill: "success", onFill: "onSuccess", text: "successText" },
  // Deliberately neutral (primary): "work to do" is not an error.
  ready_with_work: { icon: "alert", label: "Ready with work on these topics", fill: "primary", onFill: "onPrimary", text: "link" },
  high_risk: { icon: "warning", label: "High risk", fill: "error", onFill: "onError", text: "errorText" },
};

/** Achievements are the only place accent-gold is used as a fill. */
export const achievementDisplay = { fill: "accentGold", onFill: "onAccentGold" } as const;
