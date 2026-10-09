import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MockResult, PREDICTION_NOTE, predict } from "../src";
import { exam } from "./fixtures";

const NOW = new Date("2027-04-01T12:00:00Z");
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000);

function utmeResult(overallPercent: number, over: Partial<MockResult> = {}): MockResult {
  return {
    sessionId: "s" + Math.random(),
    studentId: "stu-1",
    examId: "UTME",
    serverValidated: true,
    supervised: false,
    takenAt: daysAgo(1),
    subjects: [],
    totalPoints: overallPercent * 4,
    totalMax: 400,
    overallPercent,
    topicLoss: [],
    ineligibleReasons: [],
    eligibleForPrediction: true,
    ...over,
  };
}

function wassceResult(subjectPercents: Record<string, number>, over: Partial<MockResult> = {}): MockResult {
  return {
    ...utmeResult(0),
    examId: "WASSCE",
    subjects: Object.entries(subjectPercents).map(([code, percent]) => ({ code, total: 50, answered: 50, correct: Math.round(percent / 2), points: percent, percent })),
    ...over,
  };
}

describe("UTME prediction", () => {
  const utme = exam("UTME");

  it("returns no prediction without an eligible mock", () => {
    expect(predict(utme, [], NOW).status).toBe("none");
    expect(predict(utme, [utmeResult(70, { eligibleForPrediction: false, ineligibleReasons: ["hints_used"] })], NOW).status).toBe("none");
  });

  it("is always a range (low < high) with the plain-language note", () => {
    const p = predict(utme, [utmeResult(60)], NOW);
    expect(p.status).toBe("ok");
    if (p.status !== "ok" || p.kind !== "utme_scaled") throw new Error();
    expect(p.low).toBeLessThan(p.mid);
    expect(p.mid).toBeLessThan(p.high);
    expect(p.mid).toBe(240);
    expect(p.max).toBe(400);
    expect(p.note).toBe("Your predicted score shows where you are now, not a guarantee.");
    expect(p.note).toBe(PREDICTION_NOTE);
  });

  it("stays within 0-400", () => {
    const hi = predict(utme, [utmeResult(99)], NOW);
    const lo = predict(utme, [utmeResult(1)], NOW);
    if (hi.status !== "ok" || lo.status !== "ok" || hi.kind !== "utme_scaled" || lo.kind !== "utme_scaled") throw new Error();
    expect(hi.high).toBeLessThanOrEqual(400);
    expect(lo.low).toBeGreaterThanOrEqual(0);
  });

  it("ignores unvalidated and ineligible mocks and other exams", () => {
    const base = predict(utme, [utmeResult(60)], NOW);
    const noisy = predict(
      utme,
      [
        utmeResult(60),
        utmeResult(95, { eligibleForPrediction: false, ineligibleReasons: ["paused"] }),
        { ...utmeResult(95), serverValidated: false as unknown as true },
        utmeResult(95, { examId: "WASSCE" }),
      ],
      NOW,
    );
    expect(noisy).toEqual(base);
  });

  it("supervised school mocks outweigh unsupervised home mocks", () => {
    const home = utmeResult(80, { supervised: false });
    const school = utmeResult(50, { supervised: true });
    const p = predict(utme, [home, school], NOW);
    if (p.status !== "ok" || p.kind !== "utme_scaled") throw new Error();
    // Equal weights would give 65% = 260. Supervised counts double => 60% = 240.
    expect(p.mid).toBeCloseTo(240, -1);
    expect(p.mid).toBeLessThan(260);
  });

  it("recent mocks outweigh old ones (improvement shows)", () => {
    const old = utmeResult(40, { takenAt: daysAgo(120) });
    const recent = utmeResult(70, { takenAt: daysAgo(2) });
    const p = predict(utme, [old, recent], NOW);
    if (p.status !== "ok" || p.kind !== "utme_scaled") throw new Error();
    expect(p.mid).toBeGreaterThan(0.55 * 400);
  });

  it("the range narrows as consistent evidence accumulates", () => {
    const width = (n: number) => {
      const p = predict(utme, Array.from({ length: n }, () => utmeResult(60)), NOW);
      if (p.status !== "ok" || p.kind !== "utme_scaled") throw new Error();
      return p.high - p.low;
    };
    expect(width(4)).toBeLessThan(width(1));
    expect(width(9)).toBeLessThanOrEqual(width(4));
  });

  it("the range widens when results are inconsistent", () => {
    const steady = predict(utme, [utmeResult(60), utmeResult(60)], NOW);
    const erratic = predict(utme, [utmeResult(30), utmeResult(90)], NOW);
    if (steady.status !== "ok" || erratic.status !== "ok" || steady.kind !== "utme_scaled" || erratic.kind !== "utme_scaled") throw new Error();
    expect(erratic.high - erratic.low).toBeGreaterThan(steady.high - steady.low);
  });
});

describe("WASSCE prediction", () => {
  const w = exam("WASSCE");
  it("gives a grade RANGE per subject and a credit benchmark outlook", () => {
    const p = predict(w, [wassceResult({ english: 72, mathematics: 66, physics: 58, chemistry: 62, biology: 80 })], NOW);
    if (p.status !== "ok" || p.kind !== "graded") throw new Error();
    expect(p.note).toBe(PREDICTION_NOTE);
    const eng = p.subjects.find((s) => s.code === "english")!;
    expect(eng.lowPercent).toBeLessThan(eng.highPercent);
    expect(p.credits.min).toBeLessThanOrEqual(p.credits.max);
    expect(["likely", "possible", "unlikely"]).toContain(p.benchmark);
  });

  it("'unlikely' when even the optimistic end misses the benchmark", () => {
    const p = predict(w, [wassceResult({ english: 20, mathematics: 20, physics: 20, chemistry: 20, biology: 20 })], NOW);
    if (p.status !== "ok" || p.kind !== "graded") throw new Error();
    expect(p.benchmark).toBe("unlikely");
  });

  it("'likely' for consistently strong results across several mocks", () => {
    const strong = wassceResult({ english: 85, mathematics: 85, physics: 85, chemistry: 85, biology: 85 });
    const p = predict(w, [strong, { ...strong, sessionId: "b" }, { ...strong, sessionId: "c" }], NOW);
    if (p.status !== "ok" || p.kind !== "graded") throw new Error();
    expect(p.benchmark).toBe("likely");
  });
});

describe("principle 1: effort rewards never feed the prediction", () => {
  const read = (f: string) => readFileSync(join(__dirname, "..", "src", f), "utf8");
  it("prediction.ts does not import rewards, attempts or entitlements", () => {
    const src = read("prediction.ts");
    const imports = [...src.matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1]);
    expect(imports.sort()).toEqual(["./exams", "./grading", "./scoring"].sort());
  });
  it("predict() takes only exam, mock results, clock and config - there is no argument for XP/streaks/points", () => {
    expect(predict.length).toBeLessThanOrEqual(4);
    const sig = /export function predict\(([\s\S]*?)\):/.exec(read("prediction.ts"))![1]!;
    expect(sig).not.toMatch(/xp|streak|badge|point|reward/i);
  });
});
