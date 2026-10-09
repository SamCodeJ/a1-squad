import { AnswerKeyItem, ExamConfig, MockSession, MockSubmission, SEED_EXAMS, SubmittedAnswer, getExam, getSubject } from "../src";

export const exam = (id: "UTME" | "WASSCE" | "NECO" | "POST_UTME"): ExamConfig => getExam(SEED_EXAMS, id);

export const T0 = new Date("2027-03-01T09:00:00Z");

export interface BuiltMock {
  session: MockSession;
  key: AnswerKeyItem[];
}

/** A full-length mock for the given subjects, with `topicsPerSubject` topics cycling through the questions. */
export function buildMock(e: ExamConfig, subjects: string[], opts: Partial<MockSession> & { topicsPerSubject?: number } = {}): BuiltMock {
  const { topicsPerSubject = 4, ...rest } = opts;
  const key: AnswerKeyItem[] = [];
  for (const code of subjects) {
    const cfg = getSubject(e, code);
    for (let i = 0; i < cfg.questionCount; i++) {
      key.push({
        questionId: `${code}-q${i}`,
        subject: code,
        topicId: `${code}-topic${i % topicsPerSubject}`,
        correctOption: i % cfg.optionsPerQuestion,
        optionCount: cfg.optionsPerQuestion,
      });
    }
  }
  const session: MockSession = {
    id: "mock-1",
    studentId: "stu-1",
    examId: e.id,
    subjects,
    startedAt: T0,
    supervised: false,
    hintsUsed: 0,
    pauseCount: 0,
    questionIds: key.map((k) => k.questionId),
    ...rest,
  };
  return { session, key };
}

/** Answers where the first `correctCount` questions of each subject are right and the rest are wrong. */
export function answersWithCorrectPerSubject(key: AnswerKeyItem[], correctPerSubject: Record<string, number>): SubmittedAnswer[] {
  const seen: Record<string, number> = {};
  return key.map((k) => {
    const n = (seen[k.subject] = (seen[k.subject] ?? 0) + 1);
    const right = n <= (correctPerSubject[k.subject] ?? 0);
    return { questionId: k.questionId, selectedOption: right ? k.correctOption : (k.correctOption + 1) % k.optionCount };
  });
}

export function submissionAt(answers: SubmittedAnswer[], minutesAfterStart: number): MockSubmission {
  return { answers, receivedAt: new Date(T0.getTime() + minutesAfterStart * 60_000) };
}
