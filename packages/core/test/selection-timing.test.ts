import { describe, expect, it } from "vitest";
import { Candidate, QuestionTelemetry, diagnosticCount, isOnBrandTone, selectQuestions, timeManagement } from "../src";

const pool = (n: number, topics = 4): Candidate[] =>
  Array.from({ length: n }, (_, i) => ({
    questionId: `q${String(i).padStart(3, "0")}`,
    versionId: `v${i}`,
    topicId: `t${i % topics}`,
    subject: "english",
    difficulty: ((i * 7) % 5) + 1,
  }));

describe("selectQuestions", () => {
  it("is deterministic for a seed and different for another seed", () => {
    const a = selectQuestions(pool(60), 20, "seed-1").map((c) => c.questionId);
    const b = selectQuestions(pool(60), 20, "seed-1").map((c) => c.questionId);
    const c = selectQuestions(pool(60), 20, "seed-2").map((c) => c.questionId);
    expect(a).toEqual(b);
    expect(a).not.toEqual(c);
  });

  it("does not depend on the order the pool arrives in", () => {
    const p = pool(40);
    expect(selectQuestions([...p].reverse(), 15, "s").map((c) => c.questionId)).toEqual(selectQuestions(p, 15, "s").map((c) => c.questionId));
  });

  it("never repeats a question, never exceeds the count, and returns fewer when the pool is small", () => {
    const dup = [...pool(10), ...pool(10)];
    const out = selectQuestions(dup, 8, "x");
    expect(new Set(out.map((c) => c.questionId)).size).toBe(out.length);
    expect(out).toHaveLength(8);
    expect(selectQuestions(pool(5), 20, "x")).toHaveLength(5);
    expect(selectQuestions(pool(5), 0, "x")).toEqual([]);
  });

  it("spreads across topics evenly", () => {
    const out = selectQuestions(pool(80, 4), 20, "spread");
    const counts = new Map<string, number>();
    for (const c of out) counts.set(c.topicId, (counts.get(c.topicId) ?? 0) + 1);
    expect([...counts.values()].sort()).toEqual([5, 5, 5, 5]);
  });

  it("respects topic weights", () => {
    const out = selectQuestions(pool(80, 2), 30, "w", { topicWeights: new Map([["t0", 2], ["t1", 1]]) });
    const t0 = out.filter((c) => c.topicId === "t0").length;
    expect(t0).toBe(20);
  });

  it("follows the difficulty mix as closely as the pool allows", () => {
    const out = selectQuestions(pool(200, 4), 40, "mix");
    const easy = out.filter((c) => c.difficulty <= 2).length;
    const hard = out.filter((c) => c.difficulty >= 4).length;
    expect(easy / 40).toBeGreaterThan(0.2);
    expect(easy / 40).toBeLessThan(0.45);
    expect(hard / 40).toBeLessThan(0.35);
  });

  it("diagnosticCount is a quarter of the paper with a floor of 5", () => {
    expect(diagnosticCount(60, 0.25)).toBe(15);
    expect(diagnosticCount(40, 0.25)).toBe(10);
    expect(diagnosticCount(10, 0.25)).toBe(5);
    expect(diagnosticCount(3, 0.25)).toBe(3);
  });
});

describe("timeManagement", () => {
  const make = (n: number, f: (i: number) => Partial<QuestionTelemetry>): QuestionTelemetry[] =>
    Array.from({ length: n }, (_, i) => ({ questionId: `q${i}`, subject: "english", position: i + 1, answered: true, correct: true, timeSpentMs: 60_000, ...f(i) }));

  it("praises a steady pace", () => {
    const r = timeManagement({ questions: make(40, () => ({})), limitSeconds: 40 * 60 });
    expect(r.pace).toBe("on_track");
    expect(r.tips.map((t) => t.code)).toEqual(["good_pace"]);
    expect(r.expectedSecondsPerQuestion).toBe(60);
  });

  it("notices running out of time at the end", () => {
    const r = timeManagement({ questions: make(40, (i) => (i >= 36 ? { answered: false, correct: false, timeSpentMs: 0 } : {})), limitSeconds: 2400 });
    expect(r.tips.map((t) => t.code)).toContain("ran_out_of_time");
    expect(r.unanswered).toBe(4);
  });

  it("notices a slow pace and long wrong questions", () => {
    const r = timeManagement({ questions: make(20, (i) => (i < 4 ? { correct: false, timeSpentMs: 200_000 } : { timeSpentMs: 80_000 })), limitSeconds: 1200 });
    expect(r.pace).toBe("slow");
    expect(r.tips.map((t) => t.code)).toEqual(expect.arrayContaining(["too_slow_overall", "spent_long_on_wrong"]));
    expect(r.slowAndWrong).toEqual([1, 2, 3, 4]);
  });

  it("notices fast wrong guesses and a rushed, less accurate finish", () => {
    const r = timeManagement({
      questions: make(40, (i) => (i >= 32 ? { timeSpentMs: 8_000, correct: false } : i % 5 === 0 ? { timeSpentMs: 10_000, correct: false } : {})),
      limitSeconds: 2400,
    });
    const codes = r.tips.map((t) => t.code);
    expect(codes).toContain("fast_guesses");
    expect(codes).toContain("rushed_finish");
  });

  it("copes with missing timing data", () => {
    const r = timeManagement({ questions: make(10, () => ({ timeSpentMs: undefined })), limitSeconds: 600 });
    expect(r.pace).toBe("unknown");
    expect(r.avgSecondsPerQuestion).toBeNull();
    expect(r.tips.map((t) => t.code)).toEqual(["no_timing_data"]);
    expect(timeManagement({ questions: [], limitSeconds: 600 }).questions).toBe(0);
  });

  it("reports per-subject pace and accuracy", () => {
    const qs = [...make(10, () => ({ subject: "english" })), ...make(10, (i) => ({ subject: "mathematics", position: 11 + i, correct: i < 5 }))];
    const r = timeManagement({ questions: qs, limitSeconds: 1200 });
    expect(r.perSubject.find((s) => s.subject === "mathematics")).toMatchObject({ questions: 10, accuracy: 50 });
  });

  it("all advice stays in the brand tone", () => {
    const bad = make(40, (i) => ({ correct: false, timeSpentMs: i % 2 ? 5_000 : 200_000, changes: 3, answered: i < 30 }));
    for (const t of timeManagement({ questions: bad, limitSeconds: 2400 }).tips) expect(isOnBrandTone(t.message), t.message).toBe(true);
  });
});
