import { CreditBenchmark, ExamConfig, GradeBand, getSubject } from "./exams";

const round2 = (n: number) => Math.round(n * 100) / 100;

export function percentToBand(bands: GradeBand[], percent: number): GradeBand {
  const p = Math.max(0, Math.min(100, percent));
  const band = bands.find((b) => p >= b.minPercent);
  if (!band) throw new Error("Grade bands do not cover 0%");
  return band;
}

/**
 * Marks for one subject, on the exam's own scale.
 *  - UTME: out of `perSubjectMax` (100), so four subjects total 400.
 *  - Graded exams: percentage (0-100); the grade comes from `percentToBand`.
 */
export function subjectPoints(exam: ExamConfig, subjectCode: string, correct: number): number {
  const total = getSubject(exam, subjectCode).questionCount;
  if (correct < 0 || correct > total) throw new Error("correct out of range");
  const max = exam.scoring.kind === "utme_scaled" ? exam.scoring.perSubjectMax : 100;
  return round2((correct / total) * max);
}

/** Value of ONE question in this subject, on the same scale as `subjectPoints`. */
export function questionWeight(exam: ExamConfig, subjectCode: string): number {
  const total = getSubject(exam, subjectCode).questionCount;
  const max = exam.scoring.kind === "utme_scaled" ? exam.scoring.perSubjectMax : 100;
  return max / total;
}

export interface CreditSummary {
  credits: number;
  subjects: number;
  includesRequired: boolean;
  /** "Five credits including English Language and Mathematics". */
  benchmarkMet: boolean;
}

export function creditSummary(
  bands: GradeBand[],
  benchmark: CreditBenchmark,
  subjects: { code: string; percent: number }[],
): CreditSummary {
  const credited = subjects.filter((s) => percentToBand(bands, s.percent).credit);
  const codes = new Set(credited.map((s) => s.code));
  const includesRequired = benchmark.mustInclude.every((c) => codes.has(c));
  return {
    credits: credited.length,
    subjects: subjects.length,
    includesRequired,
    benchmarkMet: credited.length >= benchmark.creditsRequired && includesRequired,
  };
}
