import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  PREDICTION_NOTE,
  PREDICTION_NOTE_TEXT,
  Question,
  SHARE_CARD_SIZES,
  ShareCardError,
  StudentProfile,
  buildShareCard,
  comebackMessage,
  isOnBrandTone,
  optionOrder,
  paywallMessage,
  readinessMessage,
  resultHeadline,
  streakMessage,
  toClientQuestion,
} from "../src";

const profile: StudentProfile = {
  nickname: "SquadTunde",
  firstName: "Tunde",
  fullName: "Tunde Adeyemi",
  schoolName: "Government College Ibadan",
  photoUrl: "https://cdn.example/photo.jpg",
  schoolVisibilityOptIn: true,
};

const base = {
  kind: "drill_score" as const,
  profile,
  facts: { score: "17/20", improvement: "+22 marks", streak: 14, badgeName: "Algebra Master", targetGap: "40 marks to go" },
  explicitStudentAction: true,
  allowedToShare: true,
};

describe("share cards", () => {
  it("shows only the nickname plus fields the student ticked", () => {
    const card = buildShareCard({ ...base, chosenFields: ["streak"] });
    expect(card.name).toBe("SquadTunde");
    expect(card.fields).toEqual({ streak: 14 });
    expect(card.brandLine).toBe("A1 Squad");
  });

  it("never includes a score the student did not choose to share", () => {
    const card = buildShareCard({ ...base, chosenFields: [] });
    expect(card.fields).toEqual({});
    expect(JSON.stringify(card)).not.toContain("17/20");
    expect(JSON.stringify(buildShareCard({ ...base, chosenFields: ["badge_name"] }))).not.toContain("17/20");
  });

  it("includes the score only when chosen", () => {
    expect(buildShareCard({ ...base, chosenFields: ["score"] }).fields).toEqual({ score: "17/20" });
  });

  it("never leaks full name, school or photo, even with school opt-in", () => {
    const text = JSON.stringify(buildShareCard({ ...base, chosenFields: ["score", "improvement", "streak", "badge_name", "target_gap"], challengeUrl: "https://a1squad.ng/c/abc" }));
    expect(text).not.toContain("Adeyemi");
    expect(text).not.toContain("Government College");
    expect(text).not.toContain("photo");
  });

  it("falls back to first name when there is no nickname", () => {
    expect(buildShareCard({ ...base, profile: { ...profile, nickname: null, firstName: "Tunde Olamide" }, chosenFields: [] }).name).toBe("Tunde");
  });

  it("is never created without an explicit student action (no automatic posting)", () => {
    expect(() => buildShareCard({ ...base, explicitStudentAction: false, chosenFields: [] })).toThrow(ShareCardError);
  });

  it("children without consent cannot share", () => {
    expect(() => buildShareCard({ ...base, allowedToShare: false, chosenFields: [] })).toThrow(/consent/);
  });

  it("carries the challenge link and fits all three vertical story formats", () => {
    expect(buildShareCard({ ...base, chosenFields: [], challengeUrl: "https://a1squad.ng/c/abc" }).challengeUrl).toBe("https://a1squad.ng/c/abc");
    for (const size of Object.values(SHARE_CARD_SIZES)) expect(size.height / size.width).toBeCloseTo(16 / 9, 2);
  });
});

describe("brand tone", () => {
  it("celebrates improvement and never mocks, whatever the result", () => {
    const messages = new Set<string>();
    for (let percent = 0; percent <= 100; percent += 5) {
      for (const previousPercent of [undefined, 0, 25, 50, 75, 100]) messages.add(resultHeadline({ percent, previousPercent }));
    }
    for (let d = -1; d <= 30; d++) messages.add(streakMessage(d));
    (["ready", "ready_with_work", "high_risk"] as const).forEach((l) => messages.add(readinessMessage(l)));
    messages.add(comebackMessage());
    messages.add(paywallMessage());
    for (const m of messages) expect(isOnBrandTone(m), m).toBe(true);
    expect(messages.size).toBeGreaterThan(8);
  });

  it("the tone check actually catches mocking language", () => {
    for (const bad of ["You are stupid", "What a failure", "Lazy students fail", "hopeless result", "You failed"]) expect(isOnBrandTone(bad)).toBe(false);
  });

  it("improvement is named plainly; a drop is framed as a plan", () => {
    expect(resultHeadline({ percent: 60, previousPercent: 38 })).toContain("22 points");
    expect(resultHeadline({ percent: 40, previousPercent: 60 })).toMatch(/climb back/);
  });

  it("the required prediction wording is identical everywhere", () => {
    expect(PREDICTION_NOTE).toBe("Your predicted score shows where you are now, not a guarantee.");
    expect(PREDICTION_NOTE_TEXT).toBe(PREDICTION_NOTE);
  });
});

describe("what the client receives", () => {
  const question = (i: number): Question => ({
    id: `q${i}`,
    examIds: ["UTME"],
    subject: "mathematics",
    topicId: "math.quadratics",
    prerequisiteSkillIds: ["algebra.factorising"],
    difficulty: 3,
    difficultySource: "reviewer_estimate",
    source: { type: "past_question", year: 2019, exam: "UTME" },
    stem: `Question ${i}: Solve $x^2 - ${i + 3}x + ${2 * i + 2} = 0$ and give both roots in the simplest form, showing every step clearly.`,
    options: ["$x = 2, 3$", "$x = -2, -3$", "$x = 1, 6$", "$x = -1, -6$"],
    correctOption: i % 4,
    workedSolution: "SECRET-SOLUTION Factorise the quadratic expression, then set each factor equal to zero.",
    optionExplanations: ["SECRET-EXPL-A", "SECRET-EXPL-B", "SECRET-EXPL-C", "SECRET-EXPL-D"],
    imageUrls: [],
    status: "approved",
    authorId: "AUTHOR-ID",
    reviewerId: "REVIEWER-ID",
    version: 4,
    history: [{ version: 1, at: new Date(), byUserId: "AUTHOR-ID", fromStatus: null, toStatus: "draft" }],
  });

  it("never contains the answer key, explanations, solution, reviewer or history", () => {
    const json = JSON.stringify(toClientQuestion(question(1), 0, "seed-1"));
    for (const secret of ["SECRET-", "AUTHOR-ID", "REVIEWER-ID", "correctOption", "workedSolution", "history", "status", "version", "difficulty"]) {
      expect(json).not.toContain(secret);
    }
  });

  it("sends options in the session's shuffled order and the server can map back", () => {
    const q = question(2);
    const c = toClientQuestion(q, 0, "seed-xyz");
    const order = optionOrder("seed-xyz", q.id, 4);
    expect(c.options).toEqual(order.map((i) => q.options[i]));
    const tapped = c.options.indexOf(q.options[q.correctOption]!);
    expect(order[tapped]).toBe(q.correctOption);
  });

  it("drills (no seed) keep the stored order", () => {
    expect(toClientQuestion(question(1), 0, null).options).toEqual(question(1).options);
  });

  it("a 20-question drill is far below the 1 MB data budget (excluding images)", () => {
    const payload = JSON.stringify(Array.from({ length: 20 }, (_, i) => toClientQuestion(question(i), i, "s")));
    const gz = gzipSync(payload).length;
    expect(payload.length).toBeLessThan(1_000_000);
    expect(gz).toBeLessThan(50_000);
    // headroom for per-answer feedback (solution + explanations) on all 20 questions as well
    const feedback = JSON.stringify(Array.from({ length: 20 }, (_, i) => ({ s: question(i).workedSolution, e: question(i).optionExplanations })));
    expect(gzipSync(payload + feedback).length).toBeLessThan(100_000);
  });
});
