/**
 * Principle 5: only a student's FIRST attempt at each question counts for
 * leaderboards and accuracy statistics. Principle 4: only server-validated
 * attempts count.
 */

export interface QuestionAttempt {
  studentId: string;
  questionId: string;
  topicId: string;
  correct: boolean;
  /** Monotonic number assigned by the SERVER on receipt (never client time). */
  serverSeq: number;
  serverValidated: boolean;
}

/**
 * The first attempt per (student, question). "First" is decided across ALL
 * attempts by server order, then dropped if it was not validated - so a
 * rejected first try can never be replaced by a lucky second try.
 */
export function firstAttempts(attempts: QuestionAttempt[]): QuestionAttempt[] {
  const first = new Map<string, QuestionAttempt>();
  for (const a of attempts) {
    const k = `${a.studentId}::${a.questionId}`;
    const cur = first.get(k);
    if (!cur || a.serverSeq < cur.serverSeq) first.set(k, a);
  }
  return [...first.values()].filter((a) => a.serverValidated);
}

export interface Accuracy {
  attempted: number;
  correct: number;
  /** 0-1, or null when nothing has been attempted. */
  accuracy: number | null;
}

export function accuracyOf(attempts: QuestionAttempt[]): Accuracy {
  const firsts = firstAttempts(attempts);
  const correct = firsts.filter((a) => a.correct).length;
  return { attempted: firsts.length, correct, accuracy: firsts.length ? correct / firsts.length : null };
}

export function accuracyByTopic(attempts: QuestionAttempt[]): Map<string, Accuracy> {
  const firsts = firstAttempts(attempts);
  const topics = new Map<string, QuestionAttempt[]>();
  for (const a of firsts) topics.set(a.topicId, [...(topics.get(a.topicId) ?? []), a]);
  return new Map([...topics].map(([t, list]) => [t, accuracyOf(list)]));
}

/** Leaderboards accept only server-validated results. */
export function isLeaderboardEligible(entry: { serverValidated: boolean }): boolean {
  return entry.serverValidated === true;
}
