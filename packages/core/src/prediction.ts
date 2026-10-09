import { ExamConfig } from "./exams";
import { creditSummary, percentToBand } from "./grading";
import { MockResult } from "./scoring";

/**
 * Predicted score (principles 1, 2, 6).
 *
 * The ONLY input is a list of server-validated MockResults. There is no
 * parameter for XP, streaks, badges, practice accuracy or time in the app, so
 * effort rewards cannot leak into the prediction. Do not add one.
 *
 *  - Only timed, full-length mocks with no hints and no pauses count.
 *  - Supervised school mocks weigh more than unsupervised home mocks.
 *  - Recent mocks weigh more than old ones (students improve).
 *  - The result is always a RANGE, shown with PREDICTION_NOTE.
 */

export const PREDICTION_NOTE = "Your predicted score shows where you are now, not a guarantee.";

export interface PredictionConfig {
  supervisedWeight: number;
  homeWeight: number;
  /** A mock's weight halves every this many days. */
  halfLifeDays: number;
  /** Half-width of the range (percentage points) with one effective mock. */
  baseMarginPct: number;
  /** The range never gets narrower than this. */
  minMarginPct: number;
  maxMarginPct: number;
}

export const DEFAULT_PREDICTION_CONFIG: PredictionConfig = {
  supervisedWeight: 2,
  homeWeight: 1,
  halfLifeDays: 45,
  baseMarginPct: 8,
  minMarginPct: 3,
  maxMarginPct: 15,
};

const DAY_MS = 86_400_000;
const round1 = (n: number) => Math.round(n * 10) / 10;
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

export interface Sample {
  value: number;
  weight: number;
}

export interface PercentRange {
  low: number;
  mid: number;
  high: number;
}

/** Weighted mean with a margin that shrinks as evidence accumulates and grows with inconsistency. */
export function rangeFromSamples(samples: Sample[], cfg: PredictionConfig): PercentRange {
  if (samples.length === 0) throw new Error("No samples");
  const sw = samples.reduce((a, s) => a + s.weight, 0);
  const mean = samples.reduce((a, s) => a + s.weight * s.value, 0) / sw;
  const sw2 = samples.reduce((a, s) => a + s.weight * s.weight, 0);
  const effectiveN = (sw * sw) / sw2;
  const variance = samples.reduce((a, s) => a + s.weight * (s.value - mean) ** 2, 0) / sw;
  const margin = clamp(cfg.baseMarginPct / Math.sqrt(effectiveN) + 0.5 * Math.sqrt(variance), cfg.minMarginPct, cfg.maxMarginPct);
  return {
    low: round1(clamp(mean - margin, 0, 100)),
    mid: round1(clamp(mean, 0, 100)),
    high: round1(clamp(mean + margin, 0, 100)),
  };
}

export function eligibleMocks(results: MockResult[], examId: string): MockResult[] {
  return results.filter((r) => r.serverValidated === true && r.eligibleForPrediction && r.examId === examId);
}

function weightOf(r: MockResult, now: Date, cfg: PredictionConfig): number {
  const ageDays = Math.max(0, (now.getTime() - r.takenAt.getTime()) / DAY_MS);
  const base = r.supervised ? cfg.supervisedWeight : cfg.homeWeight;
  return base * Math.pow(0.5, ageDays / cfg.halfLifeDays);
}

export interface NoPrediction {
  status: "none";
  reason: "no_eligible_mock";
  message: string;
}

export interface UtmePrediction {
  status: "ok";
  kind: "utme_scaled";
  low: number;
  mid: number;
  high: number;
  max: number;
  basedOnMocks: number;
  note: string;
}

export interface SubjectPrediction {
  code: string;
  lowGrade: string;
  highGrade: string;
  lowPercent: number;
  highPercent: number;
}

export interface GradedPrediction {
  status: "ok";
  kind: "graded";
  subjects: SubjectPrediction[];
  credits: { min: number; max: number };
  /** Five credits including English and Mathematics. */
  benchmark: "likely" | "possible" | "unlikely";
  basedOnMocks: number;
  note: string;
}

export type Prediction = NoPrediction | UtmePrediction | GradedPrediction;

export function predict(
  exam: ExamConfig,
  results: MockResult[],
  now: Date,
  cfg: PredictionConfig = DEFAULT_PREDICTION_CONFIG,
): Prediction {
  const mocks = eligibleMocks(results, exam.id);
  if (mocks.length === 0) {
    return {
      status: "none",
      reason: "no_eligible_mock",
      message: "Take a full timed mock to see your predicted score range.",
    };
  }

  if (exam.scoring.kind === "utme_scaled") {
    const r = rangeFromSamples(
      mocks.map((m) => ({ value: m.overallPercent, weight: weightOf(m, now, cfg) })),
      cfg,
    );
    const max = exam.scoring.totalMax;
    const scale = (p: number) => Math.round((p / 100) * max);
    return { status: "ok", kind: "utme_scaled", low: scale(r.low), mid: scale(r.mid), high: scale(r.high), max, basedOnMocks: mocks.length, note: PREDICTION_NOTE };
  }

  const bands = exam.scoring.bands;
  const bySubject = new Map<string, Sample[]>();
  for (const m of mocks) {
    const w = weightOf(m, now, cfg);
    for (const s of m.subjects) {
      const arr = bySubject.get(s.code) ?? [];
      arr.push({ value: s.percent, weight: w });
      bySubject.set(s.code, arr);
    }
  }
  const subjects: SubjectPrediction[] = [...bySubject.entries()].map(([code, samples]) => {
    const r = rangeFromSamples(samples, cfg);
    return {
      code,
      lowGrade: percentToBand(bands, r.low).grade,
      highGrade: percentToBand(bands, r.high).grade,
      lowPercent: r.low,
      highPercent: r.high,
    };
  });
  const pessimistic = creditSummary(bands, exam.scoring.benchmark, subjects.map((s) => ({ code: s.code, percent: s.lowPercent })));
  const optimistic = creditSummary(bands, exam.scoring.benchmark, subjects.map((s) => ({ code: s.code, percent: s.highPercent })));
  return {
    status: "ok",
    kind: "graded",
    subjects,
    credits: { min: pessimistic.credits, max: optimistic.credits },
    benchmark: pessimistic.benchmarkMet ? "likely" : optimistic.benchmarkMet ? "possible" : "unlikely",
    basedOnMocks: mocks.length,
    note: PREDICTION_NOTE,
  };
}
