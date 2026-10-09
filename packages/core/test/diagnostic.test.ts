import { describe, expect, it } from "vitest";
import { AnswerKeyItem, MockSession, scoreDiagnostic } from "../src";
import { T0, exam } from "./fixtures";

const key = (subject: string, n: number): AnswerKeyItem[] =>
  Array.from({ length: n }, (_, i) => ({ questionId: `${subject}-${i}`, subject, topicId: `${subject}-t${i % 2}`, correctOption: 0, optionCount: 4 }));

const session = (subjects: string[], k: AnswerKeyItem[]): MockSession => ({
  id: "d1", studentId: "s1", examId: "UTME", subjects, startedAt: T0, supervised: false, hintsUsed: 0, pauseCount: 0, questionIds: k.map((x) => x.questionId),
});

describe("scoreDiagnostic", () => {
  it("scores the share correct on the exam scale, never as a full-length mock", () => {
    const k = [...key("english", 15), ...key("mathematics", 10)];
    const answers = k.map((q) => ({ questionId: q.questionId, selectedOption: q.subject === "english" ? 0 : null }));
    const r = scoreDiagnostic(exam("UTME"), session(["english", "mathematics"], k), k, { answers, receivedAt: new Date(T0.getTime() + 600_000) });
    expect(r.subjects.find((s) => s.code === "english")).toMatchObject({ correct: 15, total: 15, points: 100 });
    expect(r.subjects.find((s) => s.code === "mathematics")).toMatchObject({ correct: 0, points: 0 });
    expect(r.totalMax).toBe(200);
    expect(r.overallPercent).toBe(50);
    expect(r.eligibleForPrediction).toBe(false);
    expect(r.ineligibleReasons).toContain("not_full_length");
  });

  it("skips subjects that have no questions served", () => {
    const k = key("english", 15);
    const r = scoreDiagnostic(exam("UTME"), session(["english", "physics", "chemistry", "biology"], k), k, { answers: [], receivedAt: new Date(T0.getTime() + 60_000) });
    expect(r.subjects.map((s) => s.code)).toEqual(["english"]);
    expect(r.totalMax).toBe(100);
  });

  it("works for graded exams too (percentage and grade per subject)", () => {
    const k = key("english", 10);
    const answers = k.map((q, i) => ({ questionId: q.questionId, selectedOption: i < 8 ? 0 : 1 }));
    const r = scoreDiagnostic(exam("WASSCE"), { ...session(["english"], k), examId: "WASSCE" }, k, { answers, receivedAt: new Date(T0.getTime() + 60_000) });
    expect(r.subjects[0]).toMatchObject({ percent: 80, grade: "A1" });
    expect(r.eligibleForPrediction).toBe(false);
  });
});
