import { ExamConfig, getSubject, sittingTimeLimitMinutes, validateSubjectSelection } from "./exams";
import { percentToBand, questionWeight, subjectPoints } from "./grading";

/**
 * SERVER-SIDE mock scoring (principle 4: never trust scores from the device).
 *
 * The client sends ONLY the options it selected. The server holds the answer
 * key, the session (start time, what was served, hints, pauses) and computes
 * everything here. There is deliberately no parameter through which a
 * client-computed score could enter.
 */

/** Allowance for unstable networks when a mock is synced/submitted late (seconds). */
export const SUBMIT_GRACE_SECONDS = 120;

export interface AnswerKeyItem {
  questionId: string;
  subject: string;
  topicId: string;
  /** Index into the ORIGINAL (unshuffled) option order. */
  correctOption: number;
  optionCount: number;
}

export interface MockSession {
  id: string;
  studentId: string;
  examId: string;
  subjects: string[];
  /** Server clock when the session was started. */
  startedAt: Date;
  supervised: boolean;
  /** Counted by the server from session events; a real exam has neither. */
  hintsUsed: number;
  pauseCount: number;
  /** Every question the server served, across all subjects. */
  questionIds: string[];
}

export interface SubmittedAnswer {
  questionId: string;
  /** Original option index, already un-shuffled by the server; null = skipped. */
  selectedOption: number | null;
}

export interface MockSubmission {
  answers: SubmittedAnswer[];
  /** Server clock at receipt - never a client-supplied timestamp. */
  receivedAt: Date;
}

export type IneligibleReason = "hints_used" | "paused" | "not_full_length" | "submitted_late";

export interface SubjectResult {
  code: string;
  total: number;
  answered: number;
  correct: number;
  /** On the exam's scale (UTME: /100; graded: percentage). */
  points: number;
  percent: number;
  grade?: string;
}

export interface TopicLoss {
  subject: string;
  topicId: string;
  questions: number;
  wrong: number;
  /** Marks lost on this topic, on the exam's scale. Sorted worst-first in `topicLoss`. */
  marksLost: number;
}

export interface MockResult {
  sessionId: string;
  studentId: string;
  examId: string;
  /** True only because the server produced this object. Leaderboards require it. */
  serverValidated: true;
  supervised: boolean;
  takenAt: Date;
  subjects: SubjectResult[];
  totalPoints: number;
  totalMax: number;
  /** Percent of maximum marks, 0-100. Input to prediction. */
  overallPercent: number;
  topicLoss: TopicLoss[];
  /** Counts toward the predicted score only if there are no reasons here. */
  ineligibleReasons: IneligibleReason[];
  eligibleForPrediction: boolean;
}

export class ScoringError extends Error {}

const round2 = (n: number) => Math.round(n * 100) / 100;

export function scoreMock(
  exam: ExamConfig,
  session: MockSession,
  answerKey: AnswerKeyItem[],
  submission: MockSubmission,
): MockResult {
  const selectionErrors = validateSubjectSelection(exam, session.subjects);
  if (selectionErrors.length) throw new ScoringError(selectionErrors.join("; "));

  const key = new Map(answerKey.map((k) => [k.questionId, k]));
  const served = new Set(session.questionIds);

  // Every served question must have a key, and belong to a chosen subject.
  for (const id of served) {
    const k = key.get(id);
    if (!k) throw new ScoringError(`No answer key for served question ${id}`);
    if (!session.subjects.includes(k.subject)) throw new ScoringError(`Question ${id} is not in a chosen subject`);
  }

  const chosen = new Map<string, number | null>();
  for (const a of submission.answers) {
    if (!served.has(a.questionId)) throw new ScoringError(`Question ${a.questionId} was not part of this mock`);
    if (chosen.has(a.questionId)) throw new ScoringError(`Duplicate answer for ${a.questionId}`);
    const k = key.get(a.questionId)!;
    if (a.selectedOption !== null && (!Number.isInteger(a.selectedOption) || a.selectedOption < 0 || a.selectedOption >= k.optionCount)) {
      throw new ScoringError(`Invalid option for ${a.questionId}`);
    }
    chosen.set(a.questionId, a.selectedOption);
  }

  const bySubject = new Map<string, { total: number; answered: number; correct: number }>();
  const byTopic = new Map<string, TopicLoss>();
  for (const code of session.subjects) bySubject.set(code, { total: 0, answered: 0, correct: 0 });

  for (const id of served) {
    const k = key.get(id)!;
    const sel = chosen.get(id) ?? null;
    const isCorrect = sel !== null && sel === k.correctOption;
    const s = bySubject.get(k.subject)!;
    s.total++;
    if (sel !== null) s.answered++;
    if (isCorrect) s.correct++;

    const tk = `${k.subject}::${k.topicId}`;
    const t = byTopic.get(tk) ?? { subject: k.subject, topicId: k.topicId, questions: 0, wrong: 0, marksLost: 0 };
    t.questions++;
    if (!isCorrect) {
      t.wrong++;
      t.marksLost += questionWeight(exam, k.subject);
    }
    byTopic.set(tk, t);
  }

  // Full length = exactly the configured number of questions in every chosen subject.
  const fullLength = session.subjects.every((code) => bySubject.get(code)!.total === getSubject(exam, code).questionCount);

  const subjects: SubjectResult[] = session.subjects.map((code) => {
    const s = bySubject.get(code)!;
    const cfg = getSubject(exam, code);
    // Score against the configured length so a short paper cannot inflate marks.
    const points = subjectPoints(exam, code, Math.min(s.correct, cfg.questionCount));
    const percent = round2((Math.min(s.correct, cfg.questionCount) / cfg.questionCount) * 100);
    const result: SubjectResult = { code, total: s.total, answered: s.answered, correct: s.correct, points, percent };
    if (exam.scoring.kind === "graded") result.grade = percentToBand(exam.scoring.bands, percent).grade;
    return result;
  });

  const perSubjectMax = exam.scoring.kind === "utme_scaled" ? exam.scoring.perSubjectMax : 100;
  const totalMax = perSubjectMax * session.subjects.length;
  const totalPoints = round2(subjects.reduce((sum, s) => sum + s.points, 0));

  const limitMs = (sittingTimeLimitMinutes(exam, session.subjects.length) * 60 + SUBMIT_GRACE_SECONDS) * 1000;
  const elapsedMs = submission.receivedAt.getTime() - session.startedAt.getTime();

  const ineligibleReasons: IneligibleReason[] = [];
  if (session.hintsUsed > 0) ineligibleReasons.push("hints_used");
  if (session.pauseCount > 0) ineligibleReasons.push("paused");
  if (!fullLength) ineligibleReasons.push("not_full_length");
  if (elapsedMs > limitMs) ineligibleReasons.push("submitted_late");

  return {
    sessionId: session.id,
    studentId: session.studentId,
    examId: session.examId,
    serverValidated: true,
    supervised: session.supervised,
    takenAt: session.startedAt,
    subjects,
    totalPoints,
    totalMax,
    overallPercent: round2((totalPoints / totalMax) * 100),
    topicLoss: [...byTopic.values()]
      .map((t) => ({ ...t, marksLost: round2(t.marksLost) }))
      .sort((a, b) => b.marksLost - a.marksLost || a.topicId.localeCompare(b.topicId)),
    ineligibleReasons,
    eligibleForPrediction: ineligibleReasons.length === 0,
  };
}
