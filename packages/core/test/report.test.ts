import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ForecastSample, ReviewItem, difficultyAdjusted, forecast, gapToTarget, readiness, weakTopics } from "../src";
import { exam } from "./fixtures";

const NOW = new Date("2027-04-01T12:00:00Z");
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000);
const utme = exam("UTME");
const wassce = exam("WASSCE");

function items(subject: string, spec: { difficulty: number; n: number; correct: number; topic?: string }[]): ReviewItem[] {
  const out: ReviewItem[] = [];
  for (const s of spec) {
    for (let i = 0; i < s.n; i++) out.push({ questionId: `${subject}-${s.difficulty}-${out.length}`, subject, topicId: s.topic ?? `${subject}-t${s.difficulty}`, difficulty: s.difficulty, correct: i < s.correct });
  }
  return out;
}

const sample = (percent: number, o: Partial<ForecastSample> = {}): ForecastSample => ({
  sessionId: `s${Math.random()}`,
  kind: "full_mock",
  takenAt: daysAgo(1),
  supervised: false,
  overallPercent: percent,
  subjects: [{ code: "english", percent }, { code: "mathematics", percent }, { code: "physics", percent }, { code: "chemistry", percent }],
  ...o,
});

describe("difficulty weighting", () => {
  it("leaves a paper at the standard mix unchanged", () => {
    // 30 easy, 50 medium, 20 hard, all at 60% accuracy => mix-weighted == raw
    const it1 = items("english", [{ difficulty: 1, n: 30, correct: 18 }, { difficulty: 3, n: 50, correct: 30 }, { difficulty: 5, n: 20, correct: 12 }]);
    const r = difficultyAdjusted(it1, ["english"]);
    expect(r.subjects[0]!.percent).toBe(60);
    expect(r.adjusted).toBe(false);
  });

  it("does not punish a student for an unusually hard paper, nor reward an easy one", () => {
    // student is 90% on easy, 60% on medium, 30% on hard.
    const hardPaper = items("english", [{ difficulty: 1, n: 20, correct: 18 }, { difficulty: 3, n: 20, correct: 12 }, { difficulty: 5, n: 20, correct: 6 }]);
    const easyPaper = items("english", [{ difficulty: 1, n: 30, correct: 27 }, { difficulty: 3, n: 20, correct: 12 }, { difficulty: 5, n: 10, correct: 3 }]);
    const h = difficultyAdjusted(hardPaper, ["english"]).subjects[0]!;
    const e = difficultyAdjusted(easyPaper, ["english"]).subjects[0]!;
    expect(h.rawPercent).toBeLessThan(e.rawPercent);
    expect(h.percent).toBe(e.percent); // same student, same adjusted score
    expect(h.percent).toBeGreaterThan(h.rawPercent);
    expect(e.percent).toBeLessThan(e.rawPercent);
  });

  it("never moves a score more than 10 points, and ignores bands with too few questions", () => {
    const wild = items("english", [{ difficulty: 1, n: 3, correct: 3 }, { difficulty: 5, n: 57, correct: 0 }]);
    const r = difficultyAdjusted(wild, ["english"]).subjects[0]!;
    expect(Math.abs(r.percent - r.rawPercent)).toBeLessThanOrEqual(10);
    const tiny = items("english", [{ difficulty: 1, n: 2, correct: 2 }, { difficulty: 3, n: 40, correct: 20 }]);
    expect(difficultyAdjusted(tiny, ["english"]).subjects[0]!.percent).toBe(difficultyAdjusted(tiny, ["english"]).subjects[0]!.rawPercent);
  });
});

describe("weak topics by marks recoverable", () => {
  it("ranks by realistic gain: missed easy questions beat missed hard ones", () => {
    const list = [
      ...items("english", [{ difficulty: 1, n: 10, correct: 5, topic: "grammar" }]), // 5 easy misses
      ...items("english", [{ difficulty: 5, n: 10, correct: 0, topic: "oral" }]), // 10 hard misses
    ];
    const w = weakTopics(utme, list);
    // each english question is worth 100/60 marks in UTME
    const grammar = w.find((t) => t.topicId === "grammar")!;
    const oral = w.find((t) => t.topicId === "oral")!;
    expect(grammar.marksLost).toBeCloseTo((5 * 100) / 60, 1);
    expect(grammar.marksRecoverable).toBeCloseTo((5 * 100) / 60, 1);
    expect(oral.marksLost).toBeCloseTo((10 * 100) / 60, 1);
    expect(oral.marksRecoverable).toBeCloseTo((10 * 100 * 0.4) / 60, 1);
    expect(w[0]!.topicId).toBe("grammar"); // fewer misses but far more recoverable (8.3 vs 6.7 marks), though "oral" lost more outright
  });

  it("leaves out topics with no mistakes", () => {
    expect(weakTopics(utme, items("english", [{ difficulty: 2, n: 5, correct: 5 }]))).toEqual([]);
  });
});

describe("forecast (prediction v2)", () => {
  it("uses only the newest three full mocks", () => {
    const f = forecast(utme, [sample(20, { takenAt: daysAgo(40) }), sample(60, { takenAt: daysAgo(20) }), sample(62, { takenAt: daysAgo(10) }), sample(64, { takenAt: daysAgo(2) })], NOW);
    expect(f.status).toBe("ok");
    expect(f.usedSessionIds).toHaveLength(3);
    if (f.status === "ok" && f.kind === "utme_scaled") expect(f.low).toBeGreaterThan(200); // the old 20% did not drag it down
    expect(f.basis).toBe("full_mocks");
    expect(f.trendPercent).toBe(4);
  });

  it("falls back to a wider early estimate from the diagnostic, and says so", () => {
    const d = sample(55, { kind: "diagnostic" });
    const full = sample(55);
    const early = forecast(utme, [d], NOW);
    const sure = forecast(utme, [full], NOW);
    expect(early.basis).toBe("diagnostic");
    if (early.status === "ok" && early.kind === "utme_scaled" && sure.status === "ok" && sure.kind === "utme_scaled") {
      expect(early.high - early.low).toBeGreaterThan(sure.high - sure.low);
      expect(early.note).toMatch(/short diagnostic/);
      expect(early.note).toMatch(/not a guarantee/);
    } else throw new Error("expected predictions");
  });

  it("prefers full mocks over diagnostics once there is one", () => {
    const f = forecast(utme, [sample(40, { kind: "diagnostic" }), sample(70)], NOW);
    expect(f.basis).toBe("full_mocks");
    expect(f.usedSessionIds).toHaveLength(1);
  });

  it("returns a clear no-prediction result with nothing to go on", () => {
    const f = forecast(utme, [], NOW);
    expect(f).toMatchObject({ status: "none", basis: "none", beta: true });
  });

  it("gives WASSCE grade ranges and the five-credit benchmark", () => {
    const subs = ["english", "mathematics", "biology", "physics", "chemistry", "economics"].map((code) => ({ code, percent: 80 }));
    const f = forecast(wassce, [{ ...sample(80), subjects: subs }], NOW);
    expect(f.status).toBe("ok");
    if (f.status === "ok" && f.kind === "graded") {
      expect(f.benchmark).toBe("likely");
      expect(f.subjects).toHaveLength(6);
    }
  });

  it("is always labelled beta", () => {
    expect(forecast(utme, [sample(70)], NOW).beta).toBe(true);
  });
});

describe("gap to target and readiness", () => {
  const pred = (low: number, mid: number, high: number) =>
    ({ status: "ok", kind: "utme_scaled", low, mid, high, max: 400, basedOnMocks: 2, note: "n", basis: "full_mocks", beta: true, trendPercent: 0, usedSessionIds: ["a", "b"] }) as const;

  it("reports the gap in marks", () => {
    expect(gapToTarget(utme, pred(240, 260, 280), { score: 300 })).toMatchObject({ kind: "utme_scaled", gapToMid: 40, gapToLow: 60, position: "needs_work" });
    expect(gapToTarget(utme, pred(240, 260, 280), { score: 250 })).toMatchObject({ gapToMid: 0, position: "within_reach" });
    expect(gapToTarget(utme, pred(270, 290, 310), { score: 250 })).toMatchObject({ position: "on_track" });
    expect(gapToTarget(utme, pred(240, 260, 280), null)).toEqual({ kind: "no_target" });
    expect(gapToTarget(utme, forecast(utme, [], NOW), { score: 250 })).toEqual({ kind: "no_prediction" });
  });

  it("Ready only when the LOW end of the range meets the target", () => {
    expect(readiness(utme, pred(260, 280, 300), { score: 250 }).level).toBe("ready");
    expect(readiness(utme, pred(240, 280, 300), { score: 250 }).level).toBe("ready_with_work"); // mid 280 >= 225
  });

  it("Ready with work when the middle is within 90% of the target", () => {
    expect(readiness(utme, pred(200, 230, 260), { score: 250 }).level).toBe("ready_with_work");
    expect(readiness(utme, pred(150, 200, 250), { score: 250 }).level).toBe("high_risk");
  });

  it("an upward trend over at least two mocks lifts High risk to Ready with work", () => {
    const rising = { ...pred(150, 200, 250), trendPercent: 8 };
    expect(readiness(utme, rising, { score: 250 }).level).toBe("ready_with_work");
    const oneMock = { ...rising, usedSessionIds: ["a"] };
    expect(readiness(utme, oneMock, { score: 250 }).level).toBe("high_risk");
  });

  it("does not guess without data or without a target", () => {
    expect(readiness(utme, forecast(utme, [], NOW), { score: 250 }).level).toBe("not_enough_data");
    expect(readiness(utme, pred(240, 260, 280), null).level).toBe("not_enough_data");
  });

  it("flags a diagnostic-based verdict as provisional", () => {
    const early = { ...pred(260, 280, 300), basis: "diagnostic" as const };
    expect(readiness(utme, early, { score: 250 }).reasons.join(" ")).toMatch(/short diagnostic/);
  });
});

describe("the report module stays free of effort data (principle 2)", () => {
  it("mentions no XP, streaks, badges or ranks", () => {
    const src = readFileSync(join(__dirname, "../src/report.ts"), "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    expect(src).not.toMatch(/\b(xp|streak|badge|rank|leaderboard)\b/i);
  });
});
