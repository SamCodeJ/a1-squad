import { describe, expect, it } from "vitest";
import {
  PlanTopic,
  addLagosDays,
  buildDailyPlan,
  explain,
  lagosDayStart,
  lagosMonthStart,
  planBudget,
  planToUnlock,
  resolvePlan,
  revengeSchedule,
  shortExplanation,
  stagesToSettle,
} from "../src";

const topic = (id: string, over: Partial<PlanTopic> = {}): PlanTopic => ({ topicId: id, subject: "mathematics", marksRecoverable: 0, attempted: 0, practisedToday: 0, ...over });

describe("explanations", () => {
  const q = {
    correctIndex: 2,
    workedSolution: "Factorise: $x^2+5x+6=(x+2)(x+3)$, so the roots are $-2$ and $-3$.\n\nSecond paragraph that is not needed in the short version.",
    optionExplanations: [null, "Signs reversed.", null, "Both signs wrong."],
  };

  it("short explanation: the first paragraph of the worked solution when the correct option has no note", () => {
    expect(shortExplanation(q)).toBe("Factorise: $x^2+5x+6=(x+2)(x+3)$, so the roots are $-2$ and $-3$.");
  });
  it("prefers the correct option's own note", () => {
    expect(shortExplanation({ ...q, optionExplanations: [null, "x", "Because the product is 6 and the sum is 5.", "y"] })).toBe("Because the product is 6 and the sum is 5.");
  });
  it("never cuts a formula in half, and ends tidily", () => {
    const long = "Start here. " + "Then consider the expression $" + "a+".repeat(80) + "b$ carefully and keep going with more words " + "word ".repeat(30);
    const s = shortExplanation({ correctIndex: 0, workedSolution: long })!;
    expect(s.length).toBeLessThanOrEqual(245);
    expect((s.match(/\$/g) ?? []).length % 2).toBe(0);
  });
  it("returns null when there is nothing to say", () => {
    expect(shortExplanation({ correctIndex: 0 })).toBeNull();
  });

  it("free plan: short only, and says a worked solution exists", () => {
    const e = explain(q, 1, false);
    expect(e).toEqual({ short: expect.any(String), fullAvailableOnUpgrade: true });
    expect(e.workedSolution).toBeUndefined();
    expect(e.wrongOption).toBeUndefined();
  });
  it("paid plan: worked solution and the explanation for the option chosen", () => {
    const e = explain(q, 1, true);
    expect(e.workedSolution).toBe(q.workedSolution);
    expect(e.wrongOption).toBe("Signs reversed.");
    expect(e.fullAvailableOnUpgrade).toBe(false);
    expect(explain(q, 2, true).wrongOption).toBeNull(); // right answer: nothing to correct
    expect(explain(q, null, true).wrongOption).toBeNull(); // skipped
  });
});

describe("revenge schedule", () => {
  it("is due 1, 3 and 7 days after the miss, across month ends", () => {
    expect(revengeSchedule("2027-03-30")).toEqual([
      { stage: 1, dueOn: "2027-03-31" },
      { stage: 3, dueOn: "2027-04-02" },
      { stage: 7, dueOn: "2027-04-06" },
    ]);
  });
  it("an answer settles every overdue stage at once", () => {
    const slots = revengeSchedule("2027-03-01").map((s) => ({ ...s }));
    expect(stagesToSettle(slots, "2027-03-02").map((s) => s.stage)).toEqual([1]);
    expect(stagesToSettle(slots, "2027-03-20").map((s) => s.stage)).toEqual([1, 3, 7]);
    expect(stagesToSettle(slots, "2027-03-01")).toEqual([]);
  });
});

describe("Lagos date helpers", () => {
  it("adds days and finds month and day starts in Lagos time (UTC+1)", () => {
    expect(addLagosDays("2027-12-31", 1)).toBe("2028-01-01");
    expect(addLagosDays("2027-03-01", -1)).toBe("2027-02-28");
    // 23:30 UTC on 31 March is already 1 April in Lagos
    expect(lagosMonthStart(new Date("2027-03-31T23:30:00Z")).toISOString()).toBe("2027-03-31T23:00:00.000Z");
    expect(lagosMonthStart(new Date("2027-03-31T22:30:00Z")).toISOString()).toBe("2027-02-28T23:00:00.000Z");
    expect(lagosDayStart("2027-03-10").toISOString()).toBe("2027-03-09T23:00:00.000Z");
  });
});

describe("daily plan", () => {
  const topics = [
    topic("t1", { marksRecoverable: 12, attempted: 20 }),
    topic("t2", { marksRecoverable: 6, attempted: 15 }),
    topic("t3", { marksRecoverable: 3, attempted: 10 }),
    topic("t4", { marksRecoverable: 1, attempted: 10 }),
    topic("new1", { attempted: 0, syllabusWeight: 3 }),
    topic("new2", { attempted: 0, syllabusWeight: 1 }),
  ];

  it("sizes the day to the time the student has", () => {
    expect(planBudget(10)).toBe(8);
    expect(planBudget(30)).toBe(24);
    expect(planBudget(null)).toBe(16);
    expect(planBudget(1)).toBe(5);
    expect(planBudget(600)).toBe(40);
  });

  it("puts most questions on the topics losing the most marks, never fewer than 5 per drill, and uses the whole budget", () => {
    const p = buildDailyPlan({ dailyMinutes: 30, topics, revengeDue: 0, revengeAllowed: false, quotaRemaining: null });
    expect(p.totalQuestions).toBe(24);
    expect(p.items.map((i) => i.topicId)).toEqual(["t1", "t2", "t3", "t4"]);
    expect(p.items.every((i) => i.count >= 5)).toBe(true);
    expect(p.items[0]!.count).toBeGreaterThan(p.items[3]!.count);
    expect(p.items.every((i) => i.reason === "losing_marks")).toBe(true);
  });

  it("short days get fewer topics, not tiny drills", () => {
    const p = buildDailyPlan({ dailyMinutes: 10, topics, revengeDue: 0, revengeAllowed: false, quotaRemaining: null });
    expect(p.totalQuestions).toBe(8);
    expect(p.items).toHaveLength(1);
    expect(p.items[0]).toMatchObject({ topicId: "t1", count: 8 });
  });

  it("revenge first (paid only), capped at 40% of the day", () => {
    const paid = buildDailyPlan({ dailyMinutes: 30, topics, revengeDue: 30, revengeAllowed: true, quotaRemaining: null });
    expect(paid.items[0]).toMatchObject({ kind: "revenge", count: 10 });
    expect(paid.totalQuestions).toBe(24);
    const free = buildDailyPlan({ dailyMinutes: 30, topics, revengeDue: 30, revengeAllowed: false, quotaRemaining: null });
    expect(free.items.find((i) => i.kind === "revenge")).toBeUndefined();
  });

  it("points a brand-new student at topics not yet tried, heaviest syllabus topics first", () => {
    const p = buildDailyPlan({ dailyMinutes: 20, topics: [topic("a", { syllabusWeight: 1 }), topic("b", { syllabusWeight: 4 }), topic("c", { syllabusWeight: 2 })], revengeDue: 0, revengeAllowed: false, quotaRemaining: null });
    expect(p.items.map((i) => i.topicId)).toEqual(["b", "c", "a"]);
    expect(p.items.every((i) => i.reason === "not_started")).toBe(true);
  });

  it("tops weak topics up with unstarted ones when there are few weak ones", () => {
    const p = buildDailyPlan({ dailyMinutes: 30, topics: [topic("w", { marksRecoverable: 5, attempted: 9 }), topic("n", { attempted: 0 })], revengeDue: 0, revengeAllowed: false, quotaRemaining: null });
    expect(p.items.map((i) => [i.topicId, i.reason])).toEqual([["w", "losing_marks"], ["n", "not_started"]]);
  });

  it("varies the day: a topic already practised today ranks lower", () => {
    const p = buildDailyPlan({ dailyMinutes: 10, topics: [topic("done", { marksRecoverable: 10, attempted: 10, practisedToday: 10 }), topic("other", { marksRecoverable: 8, attempted: 10 })], revengeDue: 0, revengeAllowed: false, quotaRemaining: null });
    expect(p.items[0]!.topicId).toBe("other");
  });

  it("respects what is left of the free daily allowance", () => {
    const p = buildDailyPlan({ dailyMinutes: 60, topics, revengeDue: 0, revengeAllowed: false, quotaRemaining: 7 });
    expect(p.totalQuestions).toBe(7);
    expect(buildDailyPlan({ dailyMinutes: 60, topics, revengeDue: 0, revengeAllowed: false, quotaRemaining: 0 }).items).toEqual([]);
  });

  it("is deterministic", () => {
    const a = buildDailyPlan({ dailyMinutes: 25, topics, revengeDue: 3, revengeAllowed: true, quotaRemaining: null });
    const b = buildDailyPlan({ dailyMinutes: 25, topics: [...topics].reverse(), revengeDue: 3, revengeAllowed: true, quotaRemaining: null });
    expect(a).toEqual(b);
  });
});

describe("plans resolved per exam", () => {
  const NOW = new Date("2027-03-10T10:00:00Z");
  const future = new Date("2027-12-31T00:00:00Z");
  it("a pass covers only its own exam", () => {
    const subs = [{ plan: "season" as const, status: "active" as const, expiresAt: future, examId: "utme" }];
    expect(resolvePlan({ subscriptions: subs }, NOW, "utme")).toBe("season");
    expect(resolvePlan({ subscriptions: subs }, NOW, "wassce")).toBe("free");
  });
  it("the best active pass wins; expired ones are ignored", () => {
    const subs = [
      { plan: "weekly" as const, status: "active" as const, expiresAt: future, examId: "utme" },
      { plan: "season" as const, status: "active" as const, expiresAt: new Date("2027-01-01T00:00:00Z"), examId: "utme" },
    ];
    expect(resolvePlan({ subscriptions: subs }, NOW, "utme")).toBe("weekly");
  });
  it("names the cheapest plan that unlocks a feature", () => {
    expect(planToUnlock("prediction")).toBe("weekly");
    expect(planToUnlock("readiness_report")).toBe("season");
    expect(planToUnlock("pdf_report")).toBe("season");
  });
});
