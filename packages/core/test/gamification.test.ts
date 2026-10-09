import { describe, expect, it } from "vitest";
import {
  DEFAULT_RANK_TIERS,
  daysUntil,
  goalProgress,
  improvementGain,
  isTopicMastered,
  periodRange,
  qotdPercentCorrect,
  rankBoard,
  rankFor,
  rankTierProblems,
  replayStreak,
} from "../src";

const at = (s: string) => new Date(s);
const run = (start: string, n: number) => Array.from({ length: n }, (_, i) => new Date(new Date(`${start}T00:00:00Z`).getTime() + i * 86_400_000).toISOString().slice(0, 10));

describe("ranks", () => {
  it("moves up at each XP threshold and reports progress to the next", () => {
    expect(rankFor(0).rank.name).toBe("JSS Rookie");
    expect(rankFor(99).rank.name).toBe("JSS Rookie");
    expect(rankFor(100).rank.name).toBe("Junior Scholar");
    expect(rankFor(100).xpToNext).toBe(200);
    expect(rankFor(200).progressPercent).toBe(50);
    expect(rankFor(10_000).rank.name).toBe("Distinction Legend");
    expect(rankFor(99_999)).toMatchObject({ next: null, xpToNext: null, progressPercent: 100 });
  });

  it("the default ladder is valid, and bad ladders are refused with a reason", () => {
    expect(rankTierProblems(DEFAULT_RANK_TIERS)).toEqual([]);
    expect(rankTierProblems([{ atXp: 10, name: "Start" }, { atXp: 20, name: "Next" }])[0]).toContain("0 XP");
    expect(rankTierProblems([{ atXp: 0, name: "A1" }, { atXp: 0, name: "B2" }])).toEqual(expect.arrayContaining([expect.stringContaining("higher")]));
    expect(rankTierProblems([{ atXp: 0, name: "Same" }, { atXp: 5, name: "same" }])).toEqual(expect.arrayContaining([expect.stringContaining("different")]));
    expect(rankTierProblems([{ atXp: 0, name: "Only" }])).toEqual(expect.arrayContaining([expect.stringContaining("two")]));
    expect(rankTierProblems([{ atXp: 0, name: "X" }, { atXp: 1, name: "Fine name" }])[0]).toContain("2 to 30");
  });

  it("works with a configured ladder given in any order", () => {
    const tiers = [{ atXp: 50, name: "Mid" }, { atXp: 0, name: "Low" }];
    expect(rankFor(10, tiers).rank.name).toBe("Low");
    expect(rankFor(60, tiers).rank.name).toBe("Mid");
  });
});

describe("streaks and freezes", () => {
  const now = at("2026-10-20T09:00:00Z"); // 10:00 Lagos on 20 October

  it("counts consecutive days and stays alive until the end of the next day", () => {
    const s = replayStreak(["2026-10-17", "2026-10-18", "2026-10-19"], now);
    expect(s).toMatchObject({ current: 3, longest: 3, practisedToday: false, endsTonight: true });
    expect(replayStreak(["2026-10-17", "2026-10-18", "2026-10-19", "2026-10-20"], now)).toMatchObject({ current: 4, practisedToday: true, endsTonight: false });
  });

  it("a missed day with no freeze breaks it", () => {
    const s = replayStreak(["2026-10-10", "2026-10-11", "2026-10-12", "2026-10-14"], at("2026-10-14T10:00:00Z"));
    expect(s).toMatchObject({ current: 1, longest: 3, frozenDays: [] });
    expect(replayStreak(["2026-10-15", "2026-10-16"], now).current).toBe(0); // two days ago: gone
  });

  it("earns a freeze at 7 days and spends it on a single missed day", () => {
    const week = run("2026-10-01", 7); // 1-7 October
    expect(replayStreak(week, at("2026-10-08T09:00:00Z"))).toMatchObject({ current: 7, freezesHeld: 1, freezesEarned: 1 });
    const missed9th = [...week, "2026-10-09"]; // skipped the 8th
    const s = replayStreak(missed9th, at("2026-10-09T10:00:00Z"));
    expect(s).toMatchObject({ current: 8, freezesHeld: 0, frozenDays: ["2026-10-08"] });
  });

  it("a held freeze keeps the streak showing the day after a miss, and two misses still break it", () => {
    const week = run("2026-10-01", 7);
    expect(replayStreak(week, at("2026-10-09T09:00:00Z")).current).toBe(7); // missed the 8th; freeze would cover it
    expect(replayStreak(week, at("2026-10-10T09:00:00Z")).current).toBe(0); // missed the 8th and 9th
    const s = replayStreak([...week, "2026-10-10"], at("2026-10-10T09:00:00Z")); // two missed days: freeze covers only one
    expect(s.current).toBe(1);
  });

  it("holds at most two freezes", () => {
    const s = replayStreak(run("2026-09-01", 28), at("2026-09-29T09:00:00Z")); // 4 weeks: 4 earned, 2 held
    expect(s).toMatchObject({ current: 28, freezesEarned: 4, freezesHeld: 2 });
  });

  it("ignores duplicates, future days and has nothing before the first day", () => {
    expect(replayStreak([], now)).toMatchObject({ current: 0, longest: 0, freezesHeld: 0, lastDay: null, endsTonight: false });
    expect(replayStreak(["2026-10-19", "2026-10-19", "2026-10-25"], now)).toMatchObject({ current: 1, lastDay: "2026-10-19" });
  });
});

describe("badges and the question of the day", () => {
  it("topic mastery needs 80% over at least 20 first-attempt questions", () => {
    expect(isTopicMastered(20, 16)).toBe(true);
    expect(isTopicMastered(20, 15)).toBe(false);
    expect(isTopicMastered(19, 19)).toBe(false);
    expect(isTopicMastered(50, 40)).toBe(true);
  });

  it("shows the share who got it right only once enough students have answered", () => {
    expect(qotdPercentCorrect(9, 9)).toBeNull();
    expect(qotdPercentCorrect(10, 7)).toBe(70);
    expect(qotdPercentCorrect(3, 0)).toBeNull();
  });

  it("counts down to the exam day, and shows nothing without a date or after it", () => {
    expect(daysUntil("2027-03-20", at("2026-10-09T09:00:00Z"))).toBe(162);
    expect(daysUntil("2026-10-09", at("2026-10-09T09:00:00Z"))).toBe(0);
    expect(daysUntil("2026-10-01", at("2026-10-09T09:00:00Z"))).toBeNull();
    expect(daysUntil(null, at("2026-10-09T09:00:00Z"))).toBeNull();
  });
});

describe("leaderboard periods and measures", () => {
  const now = at("2026-10-14T09:00:00Z"); // Wednesday

  it("the week is Monday to Sunday in Lagos, the month is the calendar month", () => {
    expect(periodRange("week", now)).toMatchObject({ fromDay: "2026-10-12", toDay: "2026-10-19" });
    expect(periodRange("week", at("2026-10-18T22:30:00Z"))).toMatchObject({ fromDay: "2026-10-12" }); // 23:30 Sunday Lagos
    expect(periodRange("week", at("2026-10-18T23:30:00Z"))).toMatchObject({ fromDay: "2026-10-19" }); // 00:30 Monday Lagos
    expect(periodRange("month", now)).toMatchObject({ fromDay: "2026-10-01", toDay: "2026-11-01" });
    expect(periodRange("month", at("2026-12-20T09:00:00Z"))).toMatchObject({ toDay: "2027-01-01" });
  });

  it("the season uses the exam's season dates and needs them", () => {
    expect(periodRange("season", now)).toBeNull();
    expect(periodRange("season", now, { startsOn: "2026-09-01", endsOn: "2027-06-30" })).toMatchObject({ fromDay: "2026-09-01", toDay: "2027-07-01" });
  });

  it("most improved compares the newest result in the period with the one before it", () => {
    const r = [{ at: at("2026-10-01T10:00:00Z"), percent: 40 }, { at: at("2026-10-13T10:00:00Z"), percent: 52.5 }];
    const week = periodRange("week", now)!;
    expect(improvementGain(r, week.from, week.to)).toBe(12.5);
  });

  it("with nothing before the period it needs two results inside it, and says nothing for one", () => {
    const week = periodRange("week", now)!;
    expect(improvementGain([{ at: at("2026-10-13T10:00:00Z"), percent: 50 }], week.from, week.to)).toBeNull();
    expect(improvementGain([{ at: at("2026-10-12T10:00:00Z"), percent: 50 }, { at: at("2026-10-14T08:00:00Z"), percent: 58 }], week.from, week.to)).toBe(8);
    expect(improvementGain([{ at: at("2026-10-01T10:00:00Z"), percent: 50 }], week.from, week.to)).toBeNull(); // nothing in the period
  });

  it("ranks highest first, shares ranks on ties, and leaves out zero and negative values", () => {
    const rows = rankBoard([
      { id: "a", nickname: "Zed", value: 5 },
      { id: "b", nickname: "Amy", value: 9 },
      { id: "c", nickname: "Bob", value: 5 },
      { id: "d", nickname: "Cat", value: 5 },
      { id: "e", nickname: "Dan", value: 0 },
      { id: "f", nickname: "Eve", value: -3 },
      { id: "g", nickname: "Fay", value: 1 },
    ]);
    expect(rows.map((r) => [r.nickname, r.rank])).toEqual([["Amy", 1], ["Bob", 2], ["Cat", 2], ["Zed", 2], ["Fay", 5]]);
  });

  it("group goal progress is capped at 100% and knows when it is achieved", () => {
    expect(goalProgress(250, 1000)).toEqual({ done: 250, target: 1000, percent: 25, achieved: false });
    expect(goalProgress(1200, 1000)).toEqual({ done: 1200, target: 1000, percent: 100, achieved: true });
    expect(goalProgress(0, 0).target).toBe(1);
  });
});
