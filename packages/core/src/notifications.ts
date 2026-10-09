import { lagosDay } from "./locale";

/**
 * Notification rules (R1.15), kept as pure functions so every scheduler and test uses the same ones.
 *  - No notification goes out between 22:00 and 06:00 Lagos time.
 *  - At most one marketing-style ("promo") message per student per Lagos day.
 *  - "Service" messages (the student's own reminder, a streak about to end, work due, challenge results) are not marketing.
 */

export const QUIET_START_HOUR = 22;
export const QUIET_END_HOUR = 6;
export const PROMO_MAX_PER_DAY = 1;
/** A student who has not practised for this many Lagos days gets a comeback message. */
export const COMEBACK_AFTER_DAYS = 3;
/** ...and we stop asking after this long, so we never nag someone who has left. */
export const COMEBACK_GIVE_UP_DAYS = 30;
/** Days before the exam at which the countdown messages go out. */
export const COUNTDOWN_MILESTONES = [100, 60, 30, 14, 7, 1] as const;
/** The streak reminder window (Lagos hours): evening, after school, before quiet hours. */
export const STREAK_REMINDER_FROM_HOUR = 18;
/** How long after the chosen time a daily reminder is still worth sending. */
export const REMINDER_GRACE_MINUTES = 180;
/** A queued message older than this is dropped rather than sent late. */
export const STALE_AFTER_MS = 12 * 3_600_000;

export type NotificationKind = "daily_reminder" | "streak_at_risk" | "comeback" | "assignment_due" | "challenge_result" | "exam_countdown";
export type NotificationCategory = "service" | "promo";

/** Which kinds count as marketing-style. */
export const CATEGORY_OF: Record<NotificationKind, NotificationCategory> = {
  daily_reminder: "service",
  streak_at_risk: "service",
  assignment_due: "service",
  challenge_result: "service",
  comeback: "promo",
  exam_countdown: "promo",
};

/** Hour (0-23) and minute in Lagos time (UTC+1, no daylight saving). */
export function lagosClock(now: Date): { hour: number; minute: number; minutesOfDay: number } {
  const t = new Date(now.getTime() + 3_600_000);
  const hour = t.getUTCHours();
  const minute = t.getUTCMinutes();
  return { hour, minute, minutesOfDay: hour * 60 + minute };
}

export function isQuietHour(now: Date): boolean {
  const { hour } = lagosClock(now);
  return hour >= QUIET_START_HOUR || hour < QUIET_END_HOUR;
}

/** When quiet hours end after `now` (the next 06:00 Lagos). Equals `now` outside quiet hours. */
export function nextAllowedTime(now: Date): Date {
  if (!isQuietHour(now)) return now;
  const { hour, minute } = lagosClock(now);
  const minutesToWait = hour >= QUIET_START_HOUR ? (24 - hour + QUIET_END_HOUR) * 60 - minute : (QUIET_END_HOUR - hour) * 60 - minute;
  const t = new Date(now.getTime() + minutesToWait * 60_000);
  return new Date(Math.floor(t.getTime() / 60_000) * 60_000);
}

/** "HH:MM" or "HH:MM:SS" to minutes after midnight; null if it is not a time. */
export function parseTimeOfDay(s: string | null | undefined): number | null {
  const m = /^(\d{2}):(\d{2})(?::\d{2})?$/.exec(s ?? "");
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  return h > 23 || min > 59 ? null : h * 60 + min;
}

/** Is a reminder chosen for `notifyTime` due now? From that minute until the grace has passed, never in quiet hours. */
export function reminderDue(notifyTime: string | null | undefined, now: Date): boolean {
  const at = parseTimeOfDay(notifyTime);
  if (at === null || isQuietHour(now)) return false;
  const { minutesOfDay } = lagosClock(now);
  return minutesOfDay >= at && minutesOfDay < at + REMINDER_GRACE_MINUTES;
}

/** Whole Lagos days from today to `examDay` (YYYY-MM-DD); null when there is no date or it has passed. */
export function daysToExam(examDay: string | null | undefined, now: Date): number | null {
  if (!examDay) return null;
  const a = Date.parse(`${lagosDay(now)}T00:00:00Z`);
  const b = Date.parse(`${examDay}T00:00:00Z`);
  if (Number.isNaN(b)) return null;
  const n = Math.round((b - a) / 86_400_000);
  return n < 0 ? null : n;
}

export function isCountdownMilestone(daysLeft: number | null): daysLeft is number {
  return daysLeft !== null && (COUNTDOWN_MILESTONES as readonly number[]).includes(daysLeft);
}

export interface Decision {
  send: boolean;
  /** Why not: `quiet_hours` means try again later; everything else is final. */
  reason?: "quiet_hours" | "daily_promo_limit" | "stale" | "promo_off" | "push_off";
}

/** The single place that decides whether one queued message may go out now. */
export function mayDeliver(m: { category: NotificationCategory; scheduledFor: Date; promoSentToday: number; promoEnabled: boolean }, now: Date): Decision {
  if (now.getTime() - m.scheduledFor.getTime() > STALE_AFTER_MS) return { send: false, reason: "stale" };
  if (isQuietHour(now)) return { send: false, reason: "quiet_hours" };
  if (m.category === "promo") {
    if (!m.promoEnabled) return { send: false, reason: "promo_off" };
    if (m.promoSentToday >= PROMO_MAX_PER_DAY) return { send: false, reason: "daily_promo_limit" };
  }
  return { send: true };
}
