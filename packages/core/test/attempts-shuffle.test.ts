import { describe, expect, it } from "vitest";
import {
  QuestionAttempt,
  accuracyByTopic,
  accuracyOf,
  firstAttempts,
  isLeaderboardEligible,
  optionOrder,
  originalOptionIndex,
  questionOrder,
  seededShuffle,
} from "../src";

const att = (over: Partial<QuestionAttempt>): QuestionAttempt => ({
  studentId: "s1",
  questionId: "q1",
  topicId: "t1",
  correct: false,
  serverSeq: 1,
  serverValidated: true,
  ...over,
});

describe("first attempt only (principle 5)", () => {
  it("counts only the first attempt per student per question", () => {
    const a = [att({ serverSeq: 1, correct: false }), att({ serverSeq: 2, correct: true }), att({ serverSeq: 3, correct: true })];
    expect(accuracyOf(a)).toEqual({ attempted: 1, correct: 0, accuracy: 0 });
  });

  it("is independent per student and per question", () => {
    const a = [
      att({ studentId: "s1", questionId: "q1", correct: true }),
      att({ studentId: "s2", questionId: "q1", correct: false }),
      att({ studentId: "s1", questionId: "q2", correct: true, serverSeq: 5 }),
    ];
    expect(firstAttempts(a)).toHaveLength(3);
    expect(accuracyOf(a).accuracy).toBeCloseTo(2 / 3);
  });

  it("uses server order, not input order", () => {
    const a = [att({ serverSeq: 9, correct: true }), att({ serverSeq: 2, correct: false })];
    expect(accuracyOf(a).correct).toBe(0);
  });

  it("a rejected first attempt cannot be replaced by a lucky second one", () => {
    const a = [att({ serverSeq: 1, serverValidated: false, correct: false }), att({ serverSeq: 2, correct: true })];
    expect(accuracyOf(a)).toEqual({ attempted: 0, correct: 0, accuracy: null });
  });

  it("breaks accuracy down by topic", () => {
    const a = [
      att({ questionId: "q1", topicId: "algebra", correct: true }),
      att({ questionId: "q2", topicId: "algebra", correct: false }),
      att({ questionId: "q3", topicId: "geometry", correct: false }),
    ];
    const by = accuracyByTopic(a);
    expect(by.get("algebra")!.accuracy).toBe(0.5);
    expect(by.get("geometry")!.accuracy).toBe(0);
  });

  it("only server-validated entries are leaderboard-eligible (principle 4)", () => {
    expect(isLeaderboardEligible({ serverValidated: true })).toBe(true);
    expect(isLeaderboardEligible({ serverValidated: false })).toBe(false);
  });
});

describe("randomised order in mocks", () => {
  const ids = Array.from({ length: 40 }, (_, i) => `q${i}`);

  it("is deterministic for a session seed and a true permutation", () => {
    const a = seededShuffle(ids, "seed-A");
    expect(seededShuffle(ids, "seed-A")).toEqual(a);
    expect([...a].sort()).toEqual([...ids].sort());
  });

  it("differs between sessions", () => {
    expect(seededShuffle(ids, "seed-A")).not.toEqual(seededShuffle(ids, "seed-B"));
    expect(seededShuffle(ids, "seed-A")).not.toEqual(ids);
  });

  it("question order is independent per subject", () => {
    expect(questionOrder("S", "english", ids)).not.toEqual(questionOrder("S", "physics", ids));
  });

  it("option order is a permutation that maps taps back to original indexes", () => {
    for (let q = 0; q < 30; q++) {
      const order = optionOrder("S", `q${q}`, 4);
      expect([...order].sort()).toEqual([0, 1, 2, 3]);
      const correctOriginal = q % 4;
      const tapped = order.indexOf(correctOriginal);
      expect(originalOptionIndex(order, tapped)).toBe(correctOriginal);
    }
    expect(() => originalOptionIndex([0, 1, 2, 3], 4)).toThrow();
  });

  it("options really get shuffled (the correct answer does not always sit in one slot)", () => {
    const positions = new Set(Array.from({ length: 60 }, (_, q) => optionOrder("S", `q${q}`, 4).indexOf(0)));
    expect(positions.size).toBe(4);
  });

  it("supports 5-option questions", () => {
    expect([...optionOrder("S", "q", 5)].sort()).toEqual([0, 1, 2, 3, 4]);
  });
});
