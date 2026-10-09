import { describe, expect, it } from "vitest";
import {
  SEED_EXAMS,
  ScoringError,
  assertLaunchReady,
  creditSummary,
  formatNaira,
  lagosDay,
  percentToBand,
  scoreMock,
  sittingTimeLimitMinutes,
  validateExamConfig,
  validateSubjectSelection,
} from "../src";
import { answersWithCorrectPerSubject, buildMock, exam, submissionAt } from "./fixtures";

describe("exam configuration (data, not code)", () => {
  it.each(SEED_EXAMS.map((e) => [e.id, e] as const))("%s seed config is structurally valid", (_id, e) => {
    expect(validateExamConfig(e)).toEqual([]);
  });

  it("UTME: English compulsory plus three others, total out of 400", () => {
    const utme = exam("UTME");
    expect(validateSubjectSelection(utme, ["english", "mathematics", "physics", "chemistry"])).toEqual([]);
    expect(validateSubjectSelection(utme, ["mathematics", "physics", "chemistry", "biology"])).toContain("english is compulsory for UTME");
    expect(validateSubjectSelection(utme, ["english", "mathematics", "physics"])).not.toEqual([]);
    expect(validateSubjectSelection(utme, ["english", "english", "physics", "chemistry"])).toContain("Duplicate subjects selected");
    expect(utme.scoring.kind === "utme_scaled" && utme.scoring.totalMax).toBe(400);
  });

  it("flags unverified items so exams cannot go live un-CONFIRMed", () => {
    for (const e of SEED_EXAMS) {
      expect(e.confirm.length).toBeGreaterThan(0);
      expect(() => assertLaunchReady(e)).toThrow(/unverified/);
    }
    expect(() => assertLaunchReady({ ...exam("UTME"), confirm: [] })).not.toThrow();
  });

  it("rejects broken configs", () => {
    const bad = { ...exam("UTME"), scoring: { kind: "utme_scaled" as const, perSubjectMax: 100, totalMax: 300 } };
    expect(validateExamConfig(bad)).toContain("totalMax must equal perSubjectMax x subjects per sitting");
  });

  it("time limit is per sitting (UTME) or per subject (WASSCE)", () => {
    expect(sittingTimeLimitMinutes(exam("UTME"), 4)).toBe(exam("UTME").timeLimitMinutes);
    expect(sittingTimeLimitMinutes(exam("WASSCE"), 3)).toBe(exam("WASSCE").timeLimitMinutes * 3);
  });
});

describe("grading", () => {
  const bands = (exam("WASSCE").scoring as { kind: "graded"; bands: never }).bands;
  it.each([
    [100, "A1"], [75, "A1"], [74.9, "B2"], [70, "B2"], [65, "B3"], [60, "C4"], [55, "C5"], [50, "C6"], [49, "D7"], [45, "D7"], [40, "E8"], [39, "F9"], [0, "F9"],
  ])("%s%% is %s", (pct, grade) => {
    expect(percentToBand(bands, pct).grade).toBe(grade);
  });

  it("five credits including English and Mathematics", () => {
    const w = exam("WASSCE").scoring;
    if (w.kind !== "graded") throw new Error();
    const mk = (m: Record<string, number>) => Object.entries(m).map(([code, percent]) => ({ code, percent }));
    expect(creditSummary(w.bands, w.benchmark, mk({ english: 60, mathematics: 55, physics: 50, chemistry: 80, biology: 90 })).benchmarkMet).toBe(true);
    // Five credits but Maths is a D7: benchmark NOT met.
    expect(creditSummary(w.bands, w.benchmark, mk({ english: 60, mathematics: 45, physics: 50, chemistry: 80, biology: 90, economics: 70 })).benchmarkMet).toBe(false);
    // English + Maths credits but only four credits overall.
    expect(creditSummary(w.bands, w.benchmark, mk({ english: 60, mathematics: 55, physics: 50, chemistry: 80, biology: 10 })).benchmarkMet).toBe(false);
  });
});

describe("server-side mock scoring", () => {
  const utme = exam("UTME");
  const subjects = ["english", "mathematics", "physics", "chemistry"];

  it("a perfect UTME mock is 400; blank is 0", () => {
    const { session, key } = buildMock(utme, subjects);
    const perfect = scoreMock(utme, session, key, submissionAt(answersWithCorrectPerSubject(key, { english: 60, mathematics: 40, physics: 40, chemistry: 40 }), 100));
    expect(perfect.totalPoints).toBe(400);
    expect(perfect.totalMax).toBe(400);
    expect(perfect.serverValidated).toBe(true);
    const blank = scoreMock(utme, session, key, submissionAt([], 100));
    expect(blank.totalPoints).toBe(0);
    expect(blank.subjects.every((s) => s.answered === 0)).toBe(true);
  });

  it("scales each subject to /100 so English (60 Qs) and others (40 Qs) are equal weight", () => {
    const { session, key } = buildMock(utme, subjects);
    const r = scoreMock(utme, session, key, submissionAt(answersWithCorrectPerSubject(key, { english: 30, mathematics: 20, physics: 10, chemistry: 40 }), 100));
    expect(r.subjects.map((s) => s.points)).toEqual([50, 50, 25, 100]);
    expect(r.totalPoints).toBe(225);
    expect(r.overallPercent).toBeCloseTo(56.25);
  });

  it("computes marks lost per topic, worst first", () => {
    const { session, key } = buildMock(utme, ["english", "mathematics", "physics", "chemistry"], { topicsPerSubject: 2 });
    // Maths: answer every even-index question correctly, every odd one wrong => topic1 loses everything.
    const answers = key.map((k) => {
      const idx = Number(k.questionId.split("-q")[1]);
      const right = k.subject !== "mathematics" || idx % 2 === 0;
      return { questionId: k.questionId, selectedOption: right ? k.correctOption : (k.correctOption + 1) % k.optionCount };
    });
    const r = scoreMock(utme, session, key, submissionAt(answers, 100));
    expect(r.topicLoss[0]).toMatchObject({ subject: "mathematics", topicId: "mathematics-topic1", wrong: 20, questions: 20 });
    expect(r.topicLoss[0]!.marksLost).toBeCloseTo(50); // 20 of 40 questions x 2.5 marks
    expect(r.topicLoss.slice(1).every((t) => t.marksLost === 0)).toBe(true);
  });

  it("unanswered questions lose marks too", () => {
    const { session, key } = buildMock(utme, subjects);
    const r = scoreMock(utme, session, key, submissionAt([], 100));
    const lost = r.topicLoss.reduce((a, t) => a + t.marksLost, 0);
    expect(lost).toBeCloseTo(400);
  });

  it("rejects answers for questions that were not served, duplicates and bad options", () => {
    const { session, key } = buildMock(utme, subjects);
    expect(() => scoreMock(utme, session, key, submissionAt([{ questionId: "nope", selectedOption: 0 }], 10))).toThrow(ScoringError);
    expect(() =>
      scoreMock(utme, session, key, submissionAt([{ questionId: key[0]!.questionId, selectedOption: 0 }, { questionId: key[0]!.questionId, selectedOption: 1 }], 10)),
    ).toThrow(/Duplicate/);
    expect(() => scoreMock(utme, session, key, submissionAt([{ questionId: key[0]!.questionId, selectedOption: 9 }], 10))).toThrow(/Invalid option/);
    expect(() => scoreMock(utme, session, key, submissionAt([{ questionId: key[0]!.questionId, selectedOption: -1 }], 10))).toThrow(/Invalid option/);
  });

  it("rejects illegal subject selections", () => {
    const { session, key } = buildMock(utme, ["mathematics", "physics", "chemistry", "biology"]);
    expect(() => scoreMock(utme, session, key, submissionAt([], 10))).toThrow(/compulsory/);
  });

  describe("eligibility for the predicted score (exam conditions)", () => {
    const build = (over = {}) => buildMock(utme, subjects, over);
    const answers = (key: ReturnType<typeof build>["key"]) => answersWithCorrectPerSubject(key, { english: 30 });

    it("a clean, timed, full-length mock is eligible", () => {
      const { session, key } = build();
      const r = scoreMock(utme, session, key, submissionAt(answers(key), 119));
      expect(r.eligibleForPrediction).toBe(true);
      expect(r.ineligibleReasons).toEqual([]);
    });
    it("hints make it ineligible", () => {
      const { session, key } = build({ hintsUsed: 1 });
      expect(scoreMock(utme, session, key, submissionAt(answers(key), 100)).ineligibleReasons).toEqual(["hints_used"]);
    });
    it("pausing makes it ineligible", () => {
      const { session, key } = build({ pauseCount: 1 });
      expect(scoreMock(utme, session, key, submissionAt(answers(key), 100)).ineligibleReasons).toEqual(["paused"]);
    });
    it("late submission beyond the time limit plus network grace is ineligible, but within grace is fine", () => {
      const { session, key } = build();
      expect(scoreMock(utme, session, key, submissionAt(answers(key), 121)).eligibleForPrediction).toBe(true); // 1 min over: network drop allowance
      expect(scoreMock(utme, session, key, submissionAt(answers(key), 125)).ineligibleReasons).toEqual(["submitted_late"]);
    });
    it("a short (non full-length) paper is ineligible and cannot inflate marks", () => {
      const full = build();
      const keyShort = full.key.filter((k) => k.subject !== "english" || Number(k.questionId.split("-q")[1]) < 10);
      const session = { ...full.session, questionIds: keyShort.map((k) => k.questionId) };
      const ans = keyShort.map((k) => ({ questionId: k.questionId, selectedOption: k.correctOption }));
      const r = scoreMock(utme, session, keyShort, submissionAt(ans, 60));
      expect(r.ineligibleReasons).toContain("not_full_length");
      expect(r.subjects.find((s) => s.code === "english")!.points).toBeCloseTo((10 / 60) * 100, 1);
    });
    it("supervised flag is carried through for weighting", () => {
      const { session, key } = build({ supervised: true });
      expect(scoreMock(utme, session, key, submissionAt(answers(key), 100)).supervised).toBe(true);
    });
  });

  it("WASSCE mocks produce per-subject grades", () => {
    const w = exam("WASSCE");
    const { session, key } = buildMock(w, ["english", "mathematics"]);
    const r = scoreMock(w, session, key, submissionAt(answersWithCorrectPerSubject(key, { english: 40, mathematics: 20 }), 100));
    expect(r.subjects.map((s) => s.grade)).toEqual(["A1", "E8"]); // 80% and 40%
    expect(r.totalMax).toBe(200);
  });
});

describe("locale", () => {
  it("uses Africa/Lagos (UTC+1) calendar days", () => {
    expect(lagosDay(new Date("2027-03-01T22:59:00Z"))).toBe("2027-03-01");
    expect(lagosDay(new Date("2027-03-01T23:00:00Z"))).toBe("2027-03-02");
  });
  it("formats naira from integer kobo", () => {
    expect(formatNaira(150000)).toBe("\u20A61,500");
    expect(formatNaira(1234550)).toBe("\u20A612,345.50");
    expect(() => formatNaira(10.5)).toThrow();
  });
});
