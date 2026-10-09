import { ExamConfig } from "./exams";
import { questionWeight } from "./grading";
import { DEFAULT_PREDICTION_CONFIG, PredictionConfig, Prediction, PREDICTION_NOTE, predict } from "./prediction";
import { MockResult } from "./scoring";
import { MOCK_DIFFICULTY_MIX } from "./selection";

/**
 * Result reports, the difficulty-weighted prediction, gap-to-target and the
 * readiness verdict. All pure: the API feeds these server-validated facts.
 *
 * Principle 1/2 still holds - nothing here takes XP, streaks, badges or
 * practice accuracy. Only full-mock and diagnostic results go in.
 */

const round1 = (n: number) => Math.round(n * 10) / 10;
const round2 = (n: number) => Math.round(n * 100) / 100;

// ------------------------------------------------------------ per-question review

export interface ReviewItem {
  questionId: string;
  subject: string;
  topicId: string;
  /** 1-5 */
  difficulty: number;
  correct: boolean;
}

type Band = "easy" | "medium" | "hard";
const bandOf = (d: number): Band => (d <= 2 ? "easy" : d === 3 ? "medium" : "hard");

/** Mark lost on an easy question is almost certainly recoverable; on a hard one, much less so. */
export const RECOVERABLE_WEIGHT: Record<Band, number> = { easy: 1, medium: 0.8, hard: 0.4 };

/** A band with fewer questions than this says too little to correct a score with. */
const MIN_BAND_SAMPLE = 3;
/** However lopsided a paper was, the correction never moves a score by more than this many points. */
const MAX_ADJUSTMENT_PCT = 10;

// ------------------------------------------------------------ difficulty weighting

export interface AdjustedScores {
  overallPercent: number;
  subjects: { code: string; percent: number; rawPercent: number }[];
  /** Raw percent was already representative, or too few questions to say. */
  adjusted: boolean;
}

/**
 * A paper drawn with more hard questions than usual should not drag a
 * student's prediction down (nor an easy one push it up). Accuracy is measured
 * per difficulty band and recombined at the standard mock mix.
 */
export function difficultyAdjusted(
  items: readonly ReviewItem[],
  subjects: readonly string[],
  mix: { easy: number; medium: number; hard: number } = MOCK_DIFFICULTY_MIX,
): AdjustedScores {
  let anyAdjusted = false;
  const out = subjects.map((code) => {
    const mine = items.filter((i) => i.subject === code);
    if (mine.length === 0) return { code, percent: 0, rawPercent: 0 };
    const raw = (mine.filter((i) => i.correct).length / mine.length) * 100;
    const bands = (["easy", "medium", "hard"] as Band[])
      .map((b) => {
        const inBand = mine.filter((i) => bandOf(i.difficulty) === b);
        return { n: inBand.length, acc: inBand.length ? inBand.filter((i) => i.correct).length / inBand.length : 0, share: mix[b] };
      })
      .filter((b) => b.n >= MIN_BAND_SAMPLE);
    const shareSum = bands.reduce((a, b) => a + b.share, 0);
    if (bands.length < 2 || shareSum <= 0) return { code, percent: round2(raw), rawPercent: round2(raw) };
    const weighted = (bands.reduce((a, b) => a + b.acc * b.share, 0) / shareSum) * 100;
    const bounded = Math.min(raw + MAX_ADJUSTMENT_PCT, Math.max(raw - MAX_ADJUSTMENT_PCT, weighted));
    if (Math.abs(bounded - raw) > 0.005) anyAdjusted = true;
    return { code, percent: round2(Math.min(100, Math.max(0, bounded))), rawPercent: round2(raw) };
  });
  const overall = out.length ? out.reduce((a, s) => a + s.percent, 0) / out.length : 0;
  return { overallPercent: round2(overall), subjects: out, adjusted: anyAdjusted };
}

// ------------------------------------------------------------ weak topics

export interface WeakTopic {
  subject: string;
  topicId: string;
  questions: number;
  wrong: number;
  /** On the exam's own scale (UTME marks, or % points for graded exams). */
  marksLost: number;
  /** Realistic gain from revising this topic: easy misses count in full, hard ones less. */
  marksRecoverable: number;
  accuracyPercent: number;
}

export function weakTopics(exam: ExamConfig, items: readonly ReviewItem[]): WeakTopic[] {
  const by = new Map<string, WeakTopic>();
  for (const i of items) {
    const key = `${i.subject}::${i.topicId}`;
    const t = by.get(key) ?? { subject: i.subject, topicId: i.topicId, questions: 0, wrong: 0, marksLost: 0, marksRecoverable: 0, accuracyPercent: 0 };
    t.questions++;
    if (!i.correct) {
      const w = questionWeight(exam, i.subject);
      t.wrong++;
      t.marksLost += w;
      t.marksRecoverable += w * RECOVERABLE_WEIGHT[bandOf(i.difficulty)];
    }
    by.set(key, t);
  }
  return [...by.values()]
    .map((t) => ({ ...t, marksLost: round2(t.marksLost), marksRecoverable: round2(t.marksRecoverable), accuracyPercent: round1(((t.questions - t.wrong) / t.questions) * 100) }))
    .filter((t) => t.wrong > 0)
    .sort((a, b) => b.marksRecoverable - a.marksRecoverable || b.marksLost - a.marksLost || a.topicId.localeCompare(b.topicId));
}

// ------------------------------------------------------------ forecast (prediction v2, beta)

export interface ForecastSample {
  sessionId: string;
  kind: "full_mock" | "diagnostic";
  takenAt: Date;
  supervised: boolean;
  /** Difficulty-adjusted percent of maximum marks. */
  overallPercent: number;
  subjects: { code: string; percent: number }[];
}

export const FORECAST_MOCK_LIMIT = 3;
export const DIAGNOSTIC_NOTE = "This early estimate comes from a short diagnostic. Take a full timed mock for a sharper range.";

export type Forecast = Prediction & {
  /** What the range is built from. */
  basis: "full_mocks" | "diagnostic" | "none";
  beta: true;
  /** Change in overall percent from the oldest to the newest mock used. Null with fewer than 2. */
  trendPercent: number | null;
  usedSessionIds: string[];
};

function asResult(exam: ExamConfig, s: ForecastSample): MockResult {
  return {
    sessionId: s.sessionId,
    studentId: "",
    examId: exam.id,
    serverValidated: true,
    supervised: s.supervised,
    takenAt: s.takenAt,
    subjects: s.subjects.map((x) => ({ code: x.code, total: 0, answered: 0, correct: 0, points: 0, percent: x.percent })),
    totalPoints: 0,
    totalMax: 0,
    overallPercent: s.overallPercent,
    topicLoss: [],
    ineligibleReasons: [],
    eligibleForPrediction: true,
  };
}

/**
 * Prediction v2: the newest three eligible full mocks, difficulty-adjusted,
 * supervised mocks weighing double and older ones fading. With no full mock yet,
 * the newest diagnostics give an early estimate with a deliberately wider range.
 */
export function forecast(exam: ExamConfig, samples: readonly ForecastSample[], now: Date, cfg: PredictionConfig = DEFAULT_PREDICTION_CONFIG): Forecast {
  const newestFirst = (a: ForecastSample, b: ForecastSample) => b.takenAt.getTime() - a.takenAt.getTime();
  const mocks = samples.filter((s) => s.kind === "full_mock").sort(newestFirst).slice(0, FORECAST_MOCK_LIMIT);
  if (mocks.length > 0) {
    const p = predict(exam, mocks.map((m) => asResult(exam, m)), now, cfg);
    const chronological = [...mocks].reverse();
    const trend = mocks.length >= 2 ? round1(chronological[chronological.length - 1]!.overallPercent - chronological[0]!.overallPercent) : null;
    return { ...p, basis: "full_mocks", beta: true, trendPercent: trend, usedSessionIds: mocks.map((m) => m.sessionId) };
  }
  const diags = samples.filter((s) => s.kind === "diagnostic").sort(newestFirst).slice(0, 2);
  if (diags.length > 0) {
    const wide: PredictionConfig = { ...cfg, baseMarginPct: cfg.baseMarginPct * 1.75, minMarginPct: cfg.minMarginPct * 2, maxMarginPct: cfg.maxMarginPct * 1.5 };
    const p = predict(exam, diags.map((d) => asResult(exam, d)), now, wide);
    if (p.status === "ok") return { ...p, note: `${DIAGNOSTIC_NOTE} ${PREDICTION_NOTE}`, basis: "diagnostic", beta: true, trendPercent: null, usedSessionIds: diags.map((d) => d.sessionId) };
  }
  return { status: "none", reason: "no_eligible_mock", message: "Take a full timed mock to see your predicted score range.", basis: "none", beta: true, trendPercent: null, usedSessionIds: [] };
}

// ------------------------------------------------------------ gap to target

export interface Target {
  /** UTME-style total (out of the exam's maximum). */
  score?: number;
}

export type GapToTarget =
  | { kind: "no_target" }
  | { kind: "no_prediction" }
  | { kind: "utme_scaled"; target: number; max: number; gapToMid: number; gapToLow: number; position: "on_track" | "within_reach" | "needs_work" }
  | { kind: "graded"; creditsNeeded: number; creditsRange: { min: number; max: number }; benchmark: "likely" | "possible" | "unlikely" };

export function gapToTarget(exam: ExamConfig, prediction: Forecast, target: Target | null): GapToTarget {
  if (exam.scoring.kind === "graded") {
    if (prediction.status !== "ok" || prediction.kind !== "graded") return { kind: "no_prediction" };
    return { kind: "graded", creditsNeeded: exam.scoring.benchmark.creditsRequired, creditsRange: prediction.credits, benchmark: prediction.benchmark };
  }
  if (!target || target.score === undefined) return { kind: "no_target" };
  if (prediction.status !== "ok" || prediction.kind !== "utme_scaled") return { kind: "no_prediction" };
  const position = prediction.low >= target.score ? "on_track" : prediction.mid >= target.score ? "within_reach" : "needs_work";
  return {
    kind: "utme_scaled",
    target: target.score,
    max: prediction.max,
    gapToMid: Math.max(0, target.score - prediction.mid),
    gapToLow: Math.max(0, target.score - prediction.low),
    position,
  };
}

// ------------------------------------------------------------ readiness

export type ReadinessLevel = "ready" | "ready_with_work" | "high_risk" | "not_enough_data";

export interface ReadinessConfig {
  /** Predicted middle at or above this share of the target counts as "ready with work". */
  nearFraction: number;
  /** Improvement (percent points) across the mocks used that counts as an upward trend. */
  upwardTrendPercent: number;
}
export const DEFAULT_READINESS_CONFIG: ReadinessConfig = { nearFraction: 0.9, upwardTrendPercent: 3 };

export interface Readiness {
  level: ReadinessLevel;
  reasons: string[];
  usedMocks: number;
}

/**
 * Ready: even the low end of the range meets the target.
 * Ready with work: the middle is close, or the student is clearly improving across at least 2 mocks.
 * High risk: otherwise. With no prediction we say so rather than guess.
 */
export function readiness(exam: ExamConfig, prediction: Forecast, target: Target | null, cfg: ReadinessConfig = DEFAULT_READINESS_CONFIG): Readiness {
  if (prediction.status !== "ok") return { level: "not_enough_data", reasons: ["Take a full timed mock so we can show how ready you are."], usedMocks: 0 };
  const used = prediction.usedSessionIds.length;
  const improving = prediction.basis === "full_mocks" && used >= 2 && (prediction.trendPercent ?? 0) >= cfg.upwardTrendPercent;
  const early = prediction.basis === "diagnostic" ? ["This is based on a short diagnostic, so it may move a lot."] : [];

  if (prediction.kind === "graded") {
    if (prediction.benchmark === "likely") return { level: "ready", reasons: ["Your lowest likely grades still give five credits including English and Mathematics.", ...early], usedMocks: used };
    if (prediction.benchmark === "possible" || improving) return { level: "ready_with_work", reasons: [prediction.benchmark === "possible" ? "Five credits including English and Mathematics is within reach." : "You are improving mock by mock.", ...early], usedMocks: used };
    return { level: "high_risk", reasons: ["Five credits including English and Mathematics is not yet within your range.", ...early], usedMocks: used };
  }

  if (!target || target.score === undefined) return { level: "not_enough_data", reasons: ["Set a target score so we can compare it with your range."], usedMocks: used };
  if (prediction.low >= target.score) return { level: "ready", reasons: [`Your whole predicted range (${prediction.low}-${prediction.high}) is at or above your target of ${target.score}.`, ...early], usedMocks: used };
  if (prediction.mid >= target.score * cfg.nearFraction) return { level: "ready_with_work", reasons: [`Your predicted middle (${prediction.mid}) is close to your target of ${target.score}.`, ...early], usedMocks: used };
  if (improving) return { level: "ready_with_work", reasons: [`You have improved ${prediction.trendPercent} points across your last ${used} mocks.`, ...early], usedMocks: used };
  return { level: "high_risk", reasons: [`Your predicted middle (${prediction.mid}) is well below your target of ${target.score}.`, ...early], usedMocks: used };
}
