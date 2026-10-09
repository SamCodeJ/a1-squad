import { describe, expect, it } from "vitest";
import {
  CATEGORY_OF,
  COUNTDOWN_MILESTONES,
  daysToExam,
  isCountdownMilestone,
  isQuietHour,
  lagosClock,
  mayDeliver,
  nextAllowedTime,
  parseTimeOfDay,
  reminderDue,
  awardXp,
} from "../src";

/** Lagos is UTC+1 all year, so 21:00Z is 22:00 in Lagos. */
const at = (utc: string) => new Date(`2026-10-09T${utc}:00Z`);

describe("quiet hours (no message between 22:00 and 06:00 Lagos)", () => {
  it("starts at 22:00 and ends at 06:00 Lagos time", () => {
    expect(isQuietHour(at("20:59"))).toBe(false); // 21:59
    expect(isQuietHour(at("21:00"))).toBe(true); // 22:00
    expect(isQuietHour(at("23:30"))).toBe(true); // 00:30
    expect(isQuietHour(at("04:59"))).toBe(true); // 05:59
    expect(isQuietHour(at("05:00"))).toBe(false); // 06:00
  });

  it("holds a message until 06:00 the next morning", () => {
    expect(lagosClock(nextAllowedTime(at("21:30")))).toMatchObject({ hour: 6, minute: 0 });
    expect(nextAllowedTime(at("21:30")).toISOString()).toBe("2026-10-10T05:00:00.000Z");
    expect(nextAllowedTime(at("23:15")).toISOString()).toBe("2026-10-10T05:00:00.000Z"); // 00:15 Lagos, same morning
    expect(nextAllowedTime(at("12:00")).toISOString()).toBe("2026-10-09T12:00:00.000Z"); // not quiet: unchanged
  });
});

describe("the daily reminder", () => {
  it("is due from the chosen time for a few hours, never at night", () => {
    expect(reminderDue("17:30", at("16:29"))).toBe(false); // 17:29
    expect(reminderDue("17:30", at("16:30"))).toBe(true);
    expect(reminderDue("17:30", at("19:00"))).toBe(true); // 20:00
    expect(reminderDue("17:30", at("20:31"))).toBe(false); // 21:31, past the grace
    expect(reminderDue("21:30", at("20:45"))).toBe(true); // 21:45 is still before quiet hours
    expect(reminderDue("21:30", at("21:10"))).toBe(false); // 22:10 is quiet
    expect(reminderDue(null, at("10:00"))).toBe(false);
  });

  it("reads times", () => {
    expect(parseTimeOfDay("07:05")).toBe(425);
    expect(parseTimeOfDay("07:05:00")).toBe(425);
    expect(parseTimeOfDay("24:00")).toBeNull();
    expect(parseTimeOfDay("nine")).toBeNull();
  });
});

describe("the delivery gate", () => {
  const base = { category: "service" as const, scheduledFor: at("10:00"), promoSentToday: 0, promoEnabled: true };
  it("lets a service message through in the daytime", () => {
    expect(mayDeliver(base, at("10:05"))).toEqual({ send: true });
  });
  it("holds anything at night, and drops what has gone stale", () => {
    expect(mayDeliver(base, at("21:30"))).toEqual({ send: false, reason: "quiet_hours" });
    expect(mayDeliver({ ...base, scheduledFor: at("05:00") }, at("20:00"))).toEqual({ send: false, reason: "stale" });
  });
  it("allows one marketing-style message a day, and none when switched off", () => {
    const promo = { ...base, category: "promo" as const };
    expect(mayDeliver(promo, at("10:05")).send).toBe(true);
    expect(mayDeliver({ ...promo, promoSentToday: 1 }, at("10:05"))).toEqual({ send: false, reason: "daily_promo_limit" });
    expect(mayDeliver({ ...promo, promoEnabled: false }, at("10:05"))).toEqual({ send: false, reason: "promo_off" });
    // a reminder the student asked for is not marketing, so the daily promo limit never blocks it
    expect(mayDeliver({ ...base, promoSentToday: 5 }, at("10:05")).send).toBe(true);
  });
  it("classes the student's own reminders, streak, work and results as service; comebacks and countdowns as promo", () => {
    expect(CATEGORY_OF).toEqual({ daily_reminder: "service", streak_at_risk: "service", assignment_due: "service", challenge_result: "service", comeback: "promo", exam_countdown: "promo" });
  });
});

describe("exam countdown", () => {
  it("counts Lagos days to the exam", () => {
    expect(daysToExam("2026-10-09", at("09:00"))).toBe(0);
    expect(daysToExam("2026-10-16", at("09:00"))).toBe(7);
    expect(daysToExam("2026-10-08", at("09:00"))).toBeNull();
    expect(daysToExam(null, at("09:00"))).toBeNull();
    // 23:30Z is already the next day in Lagos
    expect(daysToExam("2026-10-16", at("23:30"))).toBe(6);
  });
  it("messages at 100, 60, 30, 14, 7 and 1 days", () => {
    expect([...COUNTDOWN_MILESTONES]).toEqual([100, 60, 30, 14, 7, 1]);
    expect([100, 60, 30, 14, 7, 1].every((n) => isCountdownMilestone(n))).toBe(true);
    expect(isCountdownMilestone(8)).toBe(false);
    expect(isCountdownMilestone(null)).toBe(false);
  });
});

describe("comeback double XP", () => {
  it("doubles what is earned but still respects the daily cap", () => {
    expect(awardXp({ kind: "mock_completed", serverValidated: true }, 0, 1).awarded).toBeGreaterThan(0);
    const normal = awardXp({ kind: "mock_completed", serverValidated: true }, 0, 1).awarded;
    expect(awardXp({ kind: "mock_completed", serverValidated: true }, 0, 2).awarded).toBe(normal * 2);
    const nearCap = awardXp({ kind: "mock_completed", serverValidated: true }, 195, 2);
    expect(nearCap.awarded).toBe(5);
    expect(nearCap.capped).toBe(true);
    // an action worth nothing stays worth nothing
    expect(awardXp({ kind: "mock_completed", serverValidated: false }, 0, 2).awarded).toBe(0);
  });
});
