import { ExamConfig } from "./exams";
import { AnswerKeyItem, MockResult, MockSession, MockSubmission, scoreMock } from "./scoring";

/**
 * A diagnostic is a short paper (about a quarter of the full length, or fewer
 * questions when content is still being written). Its marks are the share of
 * served questions answered correctly, shown on the exam's scale as an
 * ESTIMATE. A diagnostic is never "full length", so it can never be the basis
 * of a mock-based predicted score on its own (see `predict` for the fallback).
 */
export function scoreDiagnostic(exam: ExamConfig, session: MockSession, answerKey: AnswerKeyItem[], submission: MockSubmission): MockResult {
  const served = new Set(session.questionIds);
  const counts = new Map<string, number>();
  for (const k of answerKey) if (served.has(k.questionId)) counts.set(k.subject, (counts.get(k.subject) ?? 0) + 1);

  const subjects = session.subjects.filter((s) => (counts.get(s) ?? 0) > 0);
  const scaled: ExamConfig = {
    ...exam,
    subjects: exam.subjects.map((s) => (counts.has(s.code) ? { ...s, questionCount: counts.get(s.code)! } : s)),
    subjectsPerSitting: { min: 1, max: Math.max(1, subjects.length) },
    requiredSubjects: exam.requiredSubjects.filter((r) => subjects.includes(r)),
    scoring:
      exam.scoring.kind === "utme_scaled"
        ? { ...exam.scoring, totalMax: exam.scoring.perSubjectMax * Math.max(1, subjects.length) }
        : exam.scoring,
  };
  const result = scoreMock(scaled, { ...session, subjects }, answerKey, submission);
  const ineligibleReasons = [...new Set([...result.ineligibleReasons, "not_full_length" as const])];
  return { ...result, ineligibleReasons, eligibleForPrediction: false };
}
