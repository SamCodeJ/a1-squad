/**
 * Time-management feedback after a mock (R1.2). Based on per-question
 * telemetry the app records. Everything here is advice, never a verdict:
 * it is written to help, in the brand tone (kind, plain, no blame).
 */

export interface QuestionTelemetry {
  questionId: string;
  subject: string;
  /** 1-based position in the paper as the student saw it. */
  position: number;
  /** Time on the question, ms. Missing when the device did not report it. */
  timeSpentMs?: number;
  answered: boolean;
  correct: boolean;
  /** How many times the answer was changed. */
  changes?: number;
  flagged?: boolean;
}

export interface TimingInput {
  questions: QuestionTelemetry[];
  /** Total time allowed for the sitting, seconds. */
  limitSeconds: number;
}

export interface SubjectTiming {
  subject: string;
  questions: number;
  avgSeconds: number | null;
  expectedSeconds: number;
  accuracy: number;
}

export type TimingTipCode =
  | "ran_out_of_time"
  | "rushed_finish"
  | "too_slow_overall"
  | "spent_long_on_wrong"
  | "fast_guesses"
  | "changed_right_to_wrong"
  | "good_pace"
  | "no_timing_data";

export interface TimingTip {
  code: TimingTipCode;
  message: string;
}

export interface TimingReport {
  questions: number;
  answered: number;
  unanswered: number;
  expectedSecondsPerQuestion: number;
  avgSecondsPerQuestion: number | null;
  pace: "on_track" | "slow" | "fast" | "unknown";
  /** Positions (1-based) of questions that took more than twice the expected time and were still wrong. */
  slowAndWrong: number[];
  perSubject: SubjectTiming[];
  tips: TimingTip[];
}

const round1 = (n: number) => Math.round(n * 10) / 10;

export function timeManagement(input: TimingInput): TimingReport {
  const qs = [...input.questions].sort((a, b) => a.position - b.position);
  const n = qs.length;
  const expected = n > 0 ? input.limitSeconds / n : 0;
  const answered = qs.filter((q) => q.answered).length;
  const timed = qs.filter((q) => typeof q.timeSpentMs === "number");
  const avg = timed.length > 0 ? timed.reduce((s, q) => s + q.timeSpentMs! / 1000, 0) / timed.length : null;

  let pace: TimingReport["pace"] = "unknown";
  if (avg !== null && expected > 0) pace = avg > expected * 1.15 ? "slow" : avg < expected * 0.5 ? "fast" : "on_track";

  const tips: TimingTip[] = [];
  const lastTenth = qs.slice(Math.floor(n * 0.9));
  const unansweredAtEnd = lastTenth.filter((q) => !q.answered).length;
  if (n >= 10 && unansweredAtEnd >= Math.max(2, Math.ceil(lastTenth.length / 2))) {
    tips.push({ code: "ran_out_of_time", message: `You left ${unansweredAtEnd} of the last ${lastTenth.length} questions blank. Next time, aim for about ${Math.round(expected)} seconds per question and move on when stuck. You can come back.` });
  }

  const lastFifth = qs.slice(Math.floor(n * 0.8));
  const earlier = qs.slice(0, Math.floor(n * 0.8));
  const lastFifthTimed = lastFifth.filter((q) => typeof q.timeSpentMs === "number" && q.answered);
  if (lastFifthTimed.length >= 3 && expected > 0) {
    const lastAvg = lastFifthTimed.reduce((s, q) => s + q.timeSpentMs! / 1000, 0) / lastFifthTimed.length;
    const lastAcc = lastFifth.filter((q) => q.correct).length / Math.max(1, lastFifth.length);
    const earlyAcc = earlier.filter((q) => q.correct).length / Math.max(1, earlier.length);
    if (lastAvg < expected * 0.4 && lastAcc + 0.15 < earlyAcc) {
      tips.push({ code: "rushed_finish", message: "You sped up a lot near the end and your accuracy dipped. Keep a steady pace so the last questions get a fair look." });
    }
  }

  if (pace === "slow" && avg !== null) {
    tips.push({ code: "too_slow_overall", message: `You averaged ${Math.round(avg)} seconds a question, and the paper allows about ${Math.round(expected)}. Practise skipping the hardest questions first and returning to them.` });
  }

  const slowAndWrong = qs.filter((q) => q.answered && !q.correct && typeof q.timeSpentMs === "number" && q.timeSpentMs / 1000 > expected * 2).map((q) => q.position);
  if (slowAndWrong.length >= 2) {
    tips.push({ code: "spent_long_on_wrong", message: `On ${slowAndWrong.length} questions you spent over twice the usual time and still missed them. Flag a question that is taking too long and come back if there is time.` });
  }

  const fastWrong = qs.filter((q) => q.answered && !q.correct && typeof q.timeSpentMs === "number" && q.timeSpentMs / 1000 < expected * 0.25).length;
  if (fastWrong >= Math.max(3, Math.ceil(n * 0.15))) {
    tips.push({ code: "fast_guesses", message: `${fastWrong} answers were very quick and wrong. Reading each option once more costs only a few seconds.` });
  }

  const changedWrong = qs.filter((q) => (q.changes ?? 0) > 1 && !q.correct).length;
  if (changedWrong >= 3) {
    tips.push({ code: "changed_right_to_wrong", message: "You changed answers several times on questions you missed. Unless you spot a clear mistake, your first instinct is often a good guide." });
  }

  if (timed.length === 0) tips.push({ code: "no_timing_data", message: "We did not get timing for this mock, so there is no pace advice this time." });
  else if (tips.length === 0 && pace === "on_track") tips.push({ code: "good_pace", message: "Your pace was steady across the paper. Keep it up." });

  const subjects = [...new Set(qs.map((q) => q.subject))];
  const perSubject: SubjectTiming[] = subjects.map((subject) => {
    const sq = qs.filter((q) => q.subject === subject);
    const t = sq.filter((q) => typeof q.timeSpentMs === "number");
    return {
      subject,
      questions: sq.length,
      avgSeconds: t.length ? round1(t.reduce((s, q) => s + q.timeSpentMs! / 1000, 0) / t.length) : null,
      expectedSeconds: round1(expected),
      accuracy: sq.length ? round1((sq.filter((q) => q.correct).length / sq.length) * 100) : 0,
    };
  });

  return {
    questions: n,
    answered,
    unanswered: n - answered,
    expectedSecondsPerQuestion: round1(expected),
    avgSecondsPerQuestion: avg === null ? null : round1(avg),
    pace,
    slowAndWrong,
    perSubject,
    tips,
  };
}
