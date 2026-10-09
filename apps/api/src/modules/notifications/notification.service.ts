import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  CATEGORY_OF,
  COMEBACK_AFTER_DAYS,
  COMEBACK_GIVE_UP_DAYS,
  COMEBACK_XP_MULTIPLIER,
  NotificationKind,
  STREAK_REMINDER_FROM_HOUR,
  addLagosDays,
  daysToExam,
  isCountdownMilestone,
  isQuietHour,
  lagosClock,
  lagosDay,
  lagosDayStart,
  mayDeliver,
  parseTimeOfDay,
  reminderDue,
} from "@a1/core";
import { AuthUser } from "../../common/auth";
import { badRequest, notFound } from "../../common/errors";
import { CLOCK, Clock, PUSH, PushProvider, SMS, SmsProvider } from "../../common/platform";
import { DB, Db, all, one } from "../../db/db";
import { dayString } from "../billing/pass.service";
import { GamificationService } from "../gamification/gamification.service";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** How long the comeback double-XP lasts once the message goes out. */
const COMEBACK_BOOST_DAYS = 7;
const MAX_ATTEMPTS = 3;
/** The slower scans (they look at a lot of rows) run about once an hour. */
const HEAVY_EVERY_MS = 55 * 60_000;

interface Row {
  id: string;
  user_id: string;
  kind: NotificationKind;
  category: "service" | "promo";
  title: string;
  body: string;
  data: Record<string, unknown>;
  scheduled_for: Date;
  attempts: number;
}

export interface Prefs {
  pushEnabled: boolean;
  remindersEnabled: boolean;
  promoEnabled: boolean;
  extraChannel: "sms" | "whatsapp" | null;
}
const DEFAULT_PREFS: Prefs = { pushEnabled: true, remindersEnabled: true, promoEnabled: true, extraChannel: null };

const ordinal = (n: number) => {
  const s = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return n + (s[(v - 20) % 10] ?? s[v] ?? s[0]!);
};

/**
 * Notifications (R1.15). Messages are created by scans that only look at a student's own activity, de-duplicated by a
 * key so the same message is never made twice, and delivered through ONE gate that enforces quiet hours (22:00-06:00
 * Lagos), one marketing-style message a day, and what the student switched off.
 * In-app (the inbox) always works; push goes to the student's devices; SMS/WhatsApp is an opt-in extra and is used
 * only for service messages, never for promotions.
 */
@Injectable()
export class NotificationService {
  private log = new Logger("notifications");
  private running = false;
  private lastHeavy = 0;

  constructor(
    @Inject(DB) private db: Db,
    @Inject(CLOCK) private clock: Clock,
    @Inject(PUSH) private push: PushProvider,
    @Inject(SMS) private sms: SmsProvider,
    @Inject(GamificationService) private gamification: GamificationService,
  ) {}

  // ------------------------------------------------------------ the student's settings

  async prefs(userId: string, db: Db = this.db): Promise<Prefs> {
    const r = await one<{ push_enabled: boolean; reminders_enabled: boolean; promo_enabled: boolean; extra_channel: "sms" | "whatsapp" | null }>(
      db,
      "SELECT push_enabled, reminders_enabled, promo_enabled, extra_channel FROM notification_prefs WHERE user_id = $1",
      [userId],
    );
    return r ? { pushEnabled: r.push_enabled, remindersEnabled: r.reminders_enabled, promoEnabled: r.promo_enabled, extraChannel: r.extra_channel } : DEFAULT_PREFS;
  }

  async settings(user: AuthUser) {
    const [p, profile, devices] = await Promise.all([
      this.prefs(user.id),
      one<{ t: string | null }>(this.db, "SELECT to_char(notify_time, 'HH24:MI') AS t FROM student_profiles WHERE user_id = $1", [user.id]),
      one<{ n: string }>(this.db, "SELECT count(*)::text AS n FROM push_devices WHERE user_id = $1", [user.id]),
    ]);
    return { ...p, reminderTime: profile?.t ?? null, quietHours: { from: "22:00", to: "06:00" }, devices: Number(devices!.n) };
  }

  async updateSettings(user: AuthUser, patch: Partial<Prefs> & { reminderTime?: string | null }) {
    if (patch.reminderTime !== undefined && patch.reminderTime !== null && parseTimeOfDay(patch.reminderTime) === null) return badRequest("reminder_time_invalid", "Use a time like 17:30.");
    if (patch.extraChannel) {
      const u = await one<{ phone: string | null }>(this.db, "SELECT phone FROM users WHERE id = $1", [user.id]);
      if (!u?.phone) return badRequest("phone_required", "Add a phone number to get reminders by SMS or WhatsApp.");
    }
    const cur = await this.prefs(user.id);
    const next: Prefs = {
      pushEnabled: patch.pushEnabled ?? cur.pushEnabled,
      remindersEnabled: patch.remindersEnabled ?? cur.remindersEnabled,
      promoEnabled: patch.promoEnabled ?? cur.promoEnabled,
      extraChannel: patch.extraChannel === undefined ? cur.extraChannel : patch.extraChannel,
    };
    await this.db.tx(async (tx) => {
      await tx.query(
        `INSERT INTO notification_prefs (user_id, push_enabled, reminders_enabled, promo_enabled, extra_channel, updated_at) VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (user_id) DO UPDATE SET push_enabled = EXCLUDED.push_enabled, reminders_enabled = EXCLUDED.reminders_enabled, promo_enabled = EXCLUDED.promo_enabled, extra_channel = EXCLUDED.extra_channel, updated_at = EXCLUDED.updated_at`,
        [user.id, next.pushEnabled, next.remindersEnabled, next.promoEnabled, next.extraChannel, this.clock.now()],
      );
      if (patch.reminderTime !== undefined) await tx.query("UPDATE student_profiles SET notify_time = $2::time WHERE user_id = $1", [user.id, patch.reminderTime]);
    });
    return this.settings(user);
  }

  async registerDevice(user: AuthUser, input: { token: string; platform: "android" | "ios" | "web" }) {
    await this.db.query(
      `INSERT INTO push_devices (user_id, token, platform, last_seen) VALUES ($1,$2,$3,$4)
       ON CONFLICT (token) DO UPDATE SET user_id = EXCLUDED.user_id, platform = EXCLUDED.platform, last_seen = EXCLUDED.last_seen`,
      [user.id, input.token, input.platform, this.clock.now()],
    );
    return { ok: true };
  }

  async removeDevice(user: AuthUser, token: string) {
    await this.db.query("DELETE FROM push_devices WHERE user_id = $1 AND token = $2", [user.id, token]);
    return { ok: true };
  }

  // ------------------------------------------------------------ the inbox

  async inbox(user: AuthUser, limit = 50) {
    const rows = await all<{ id: string; kind: string; title: string; body: string; data: unknown; sent_at: Date; read_at: Date | null }>(
      this.db,
      "SELECT id, kind, title, body, data, sent_at, read_at FROM notifications WHERE user_id = $1 AND status = 'sent' ORDER BY sent_at DESC, id LIMIT $2",
      [user.id, Math.min(Math.max(limit, 1), 100)],
    );
    const unread = Number((await one<{ n: string }>(this.db, "SELECT count(*)::text AS n FROM notifications WHERE user_id = $1 AND status = 'sent' AND read_at IS NULL", [user.id]))!.n);
    return { unread, items: rows.map((r) => ({ id: r.id, kind: r.kind, title: r.title, body: r.body, data: r.data, sentAt: r.sent_at, read: r.read_at !== null })) };
  }

  async markRead(user: AuthUser, id: string) {
    const r = await this.db.query("UPDATE notifications SET read_at = coalesce(read_at, $3) WHERE id = $1 AND user_id = $2 AND status = 'sent' RETURNING 1 AS x", [id, user.id, this.clock.now()]);
    if (r.rows.length === 0) return notFound("notification_not_found");
    return { ok: true };
  }

  // ------------------------------------------------------------ making messages

  /** Queue one message. Returns its id, or null when the same message (same dedupe key) already exists. */
  async enqueue(userId: string, m: { kind: NotificationKind; title: string; body: string; data?: Record<string, unknown>; dedupeKey: string; scheduledFor?: Date }, db: Db = this.db): Promise<string | null> {
    const r = await db.query<{ id: string }>(
      `INSERT INTO notifications (user_id, kind, category, title, body, data, dedupe_key, scheduled_for) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8)
       ON CONFLICT (user_id, dedupe_key) DO NOTHING RETURNING id`,
      [userId, m.kind, CATEGORY_OF[m.kind], m.title, m.body, JSON.stringify(m.data ?? {}), m.dedupeKey, m.scheduledFor ?? this.clock.now()],
    );
    return r.rows[0]?.id ?? null;
  }

  private activeStudents = `JOIN users u ON u.id = {col} AND u.status = 'active' AND u.deleted_at IS NULL`;
  private active(col: string) {
    return this.activeStudents.replace("{col}", col);
  }

  /** The student's chosen time, once a day, if they have not already practised today. */
  private async scanReminders(now: Date) {
    if (isQuietHour(now)) return 0;
    const c = lagosClock(now);
    const hhmm = `${String(c.hour).padStart(2, "0")}:${String(c.minute).padStart(2, "0")}`;
    const today = lagosDay(now);
    const rows = await all<{ user_id: string; t: string }>(
      this.db,
      `SELECT p.user_id, to_char(p.notify_time, 'HH24:MI') AS t FROM student_profiles p ${this.active("p.user_id")}
       LEFT JOIN notification_prefs np ON np.user_id = p.user_id
       WHERE p.notify_time IS NOT NULL AND p.notify_time <= $1::time AND coalesce(np.reminders_enabled, true)
         AND NOT EXISTS (SELECT 1 FROM attempts a WHERE a.student_id = p.user_id AND a.created_at >= $2)`,
      [hhmm, lagosDayStart(today)],
    );
    let made = 0;
    for (const r of rows) {
      if (!reminderDue(r.t, now)) continue;
      const id = await this.enqueue(r.user_id, { kind: "daily_reminder", title: "Time for today's practice", body: "A few minutes now keeps your streak going.", data: { screen: "home" }, dedupeKey: `daily:${today}` });
      if (id) made++;
    }
    return made;
  }

  /** In the evening, to students whose streak will end tonight unless they practise. */
  private async scanStreaks(now: Date) {
    const c = lagosClock(now);
    if (c.hour < STREAK_REMINDER_FROM_HOUR || isQuietHour(now)) return 0;
    const today = lagosDay(now);
    const yesterday = addLagosDays(today, -1);
    const candidates = await all<{ student_id: string }>(
      this.db,
      `SELECT DISTINCT a.student_id FROM attempts a ${this.active("a.student_id")} LEFT JOIN notification_prefs np ON np.user_id = a.student_id
       WHERE a.created_at >= $1 AND a.created_at < $2 AND coalesce(np.reminders_enabled, true)
         AND NOT EXISTS (SELECT 1 FROM attempts t WHERE t.student_id = a.student_id AND t.created_at >= $2)`,
      [lagosDayStart(yesterday), lagosDayStart(today)],
    );
    let made = 0;
    for (const s of candidates) {
      const st = await this.gamification.streak(s.student_id);
      if (st.current < 1 || st.practisedToday || !st.endsTonight) continue;
      const id = await this.enqueue(s.student_id, {
        kind: "streak_at_risk",
        title: `Your ${st.current}-day streak ends tonight`,
        body: "Answer a few questions before midnight to keep it.",
        data: { screen: "practice", streak: st.current },
        dedupeKey: `streak:${today}`,
      });
      if (id) made++;
    }
    return made;
  }

  /** After a few quiet days: a friendly nudge and double XP on return. Once per stretch of absence. */
  private async scanComebacks(now: Date) {
    const rows = await all<{ student_id: string; last_at: Date }>(
      this.db,
      `SELECT l.student_id, l.last_at FROM (SELECT student_id, max(created_at) AS last_at FROM attempts GROUP BY student_id) l ${this.active("l.student_id")}
       WHERE l.last_at <= $1 AND l.last_at > $2`,
      [new Date(now.getTime() - COMEBACK_AFTER_DAYS * DAY), new Date(now.getTime() - COMEBACK_GIVE_UP_DAYS * DAY)],
    );
    let made = 0;
    for (const r of rows) {
      const lastDay = lagosDay(r.last_at);
      const id = await this.enqueue(r.student_id, {
        kind: "comeback",
        title: "We saved your spot",
        body: `Come back and earn double XP for the next ${COMEBACK_BOOST_DAYS} days.`,
        data: { screen: "home", doubleXp: true },
        dedupeKey: `comeback:${lastDay}`,
      });
      if (!id) continue;
      made++;
      await this.db.query(
        `INSERT INTO xp_boosts (student_id, multiplier, reason, ref, valid_from, valid_until) VALUES ($1,$2,'comeback',$3,$4,$5) ON CONFLICT DO NOTHING`,
        [r.student_id, COMEBACK_XP_MULTIPLIER, lastDay, now, new Date(now.getTime() + COMEBACK_BOOST_DAYS * DAY)],
      );
    }
    return made;
  }

  /** Work due in the next 24 hours that the student has not handed in (class assignments and friend challenges). */
  private async scanDue(now: Date) {
    const until = new Date(now.getTime() + DAY);
    const rows = await all<{ student_id: string; ref: string; title: string; due_at: Date; kind: string }>(
      this.db,
      `SELECT m.student_id, a.id AS ref, a.title, a.due_at, 'class' AS kind
       FROM class_assignments a JOIN class_members m ON m.class_id = a.class_id AND m.left_at IS NULL ${this.active("m.student_id")}
       WHERE a.cancelled_at IS NULL AND a.due_at > $1 AND a.due_at <= $2
         AND NOT EXISTS (SELECT 1 FROM exam_sessions s WHERE s.assignment_id = a.id AND s.student_id = m.student_id AND s.status IN ('submitted','auto_submitted'))
       UNION ALL
       SELECT gm.student_id, f.id AS ref, f.title, f.due_at, 'friends' AS kind
       FROM friend_challenges f JOIN friend_group_members gm ON gm.group_id = f.group_id AND gm.left_at IS NULL ${this.active("gm.student_id")}
       WHERE f.cancelled_at IS NULL AND f.due_at > $1 AND f.due_at <= $2
         AND NOT EXISTS (SELECT 1 FROM exam_sessions s WHERE s.friend_challenge_id = f.id AND s.student_id = gm.student_id AND s.status IN ('submitted','auto_submitted'))`,
      [now, until],
    );
    let made = 0;
    for (const r of rows) {
      const id = await this.enqueue(r.student_id, {
        kind: "assignment_due",
        title: "Due soon",
        body: `"${r.title}" is due ${lagosDay(r.due_at) === lagosDay(now) ? "today" : "tomorrow"}.`,
        data: { screen: r.kind === "class" ? "assignment" : "challenge", id: r.ref },
        dedupeKey: `due:${r.kind}:${r.ref}`,
      });
      if (id) made++;
    }
    return made;
  }

  /** Each person's best score on a challenge, best first. */
  private async ranking(column: "assignment_id" | "friend_challenge_id", id: string) {
    const rows = await all<{ student_id: string; correct: string }>(
      this.db,
      `SELECT student_id, max(c) AS correct FROM (
         SELECT s.student_id, count(*) FILTER (WHERE a.correct) AS c FROM exam_sessions s JOIN attempts a ON a.session_id = s.id
         WHERE s.${column} = $1 AND s.status IN ('submitted','auto_submitted') GROUP BY s.id, s.student_id) x GROUP BY student_id`,
      [id],
    );
    return rows.map((r) => ({ studentId: r.student_id, correct: Number(r.correct) })).sort((a, b) => b.correct - a.correct);
  }

  /** When a challenge closes, everyone who took part is told where they finished. Only their own place and the field size, never other names. */
  private async scanChallengeResults(now: Date) {
    const closed = await all<{ id: string; title: string; column: "assignment_id" | "friend_challenge_id" }>(
      this.db,
      `SELECT id, title, 'assignment_id' AS "column" FROM class_assignments WHERE kind = 'challenge' AND cancelled_at IS NULL AND due_at <= $1 AND due_at > $2
       UNION ALL
       SELECT id, title, 'friend_challenge_id' AS "column" FROM friend_challenges WHERE cancelled_at IS NULL AND due_at <= $1 AND due_at > $2`,
      [now, new Date(now.getTime() - 3 * DAY)],
    );
    let made = 0;
    for (const ch of closed) {
      const board = await this.ranking(ch.column, ch.id);
      for (const e of board) {
        const place = 1 + board.filter((x) => x.correct > e.correct).length; // tied scores share a place
        const id = await this.enqueue(e.studentId, {
          kind: "challenge_result",
          title: place === 1 ? "You won the challenge" : "Challenge results are in",
          body: `You finished ${ordinal(place)} of ${board.length} in "${ch.title}" with ${e.correct} correct.`,
          data: { screen: "challenge", id: ch.id, place, of: board.length },
          dedupeKey: `result:${ch.id}`,
        });
        if (id) made++;
      }
    }
    return made;
  }

  /** At 100, 60, 30, 14, 7 and 1 days before an exam, to students preparing for it. */
  private async scanCountdowns(now: Date) {
    const dates = await all<{ edition: string; exam_date: Date | string; code: string }>(
      this.db,
      "SELECT d.exam_edition_id AS edition, d.exam_date, e.code FROM exam_dates d JOIN exam_editions ed ON ed.id = d.exam_edition_id JOIN exams e ON e.id = ed.exam_id",
    );
    let made = 0;
    for (const d of dates) {
      const days = daysToExam(dayString(d.exam_date), now);
      if (!isCountdownMilestone(days)) continue;
      const students = await all<{ student_id: string }>(this.db, `SELECT se.student_id FROM student_exams se ${this.active("se.student_id")} WHERE se.exam_edition_id = $1`, [d.edition]);
      for (const s of students) {
        const id = await this.enqueue(s.student_id, {
          kind: "exam_countdown",
          title: days === 1 ? `${d.code} is tomorrow` : `${days} days to ${d.code}`,
          body: days === 1 ? "Rest well. A light review of your weak topics is plenty." : "Keep your daily practice going. Every day counts.",
          data: { screen: "home", daysLeft: days },
          dedupeKey: `countdown:${d.edition}:${days}`,
        });
        if (id) made++;
      }
    }
    return made;
  }

  // ------------------------------------------------------------ delivery

  /** The one gate. Returns what happened to the message. */
  private async deliver(row: Row, now: Date): Promise<"sent" | "skipped" | "deferred"> {
    const user = await one<{ phone: string | null; status: string; deleted_at: Date | null }>(this.db, "SELECT phone, status, deleted_at FROM users WHERE id = $1", [row.user_id]);
    const skip = async (reason: string) => {
      await this.db.query("UPDATE notifications SET status = 'skipped', skip_reason = $2 WHERE id = $1 AND status = 'queued'", [row.id, reason]);
      return "skipped" as const;
    };
    if (!user || user.deleted_at || user.status !== "active") return skip("account_inactive");

    const prefs = await this.prefs(row.user_id);
    if ((row.kind === "daily_reminder" || row.kind === "streak_at_risk") && !prefs.remindersEnabled) return skip("reminders_off");

    const today = lagosDay(now);
    const promoSentToday = Number(
      (await one<{ n: string }>(this.db, "SELECT count(*)::text AS n FROM notifications WHERE user_id = $1 AND category = 'promo' AND status = 'sent' AND sent_at >= $2 AND sent_at < $3", [row.user_id, lagosDayStart(today), lagosDayStart(addLagosDays(today, 1))]))!.n,
    );
    const d = mayDeliver({ category: row.category, scheduledFor: row.scheduled_for, promoSentToday, promoEnabled: prefs.promoEnabled }, now);
    if (!d.send) return d.reason === "quiet_hours" ? "deferred" : skip(d.reason ?? "blocked");

    // claim it first, so two overlapping runs can never send it twice
    const claimed = await this.db.query("UPDATE notifications SET status = 'sent', sent_at = $2 WHERE id = $1 AND status = 'queued' RETURNING 1 AS x", [row.id, now]);
    if (claimed.rows.length === 0) return "skipped";

    const channels = ["in_app"];
    if (prefs.pushEnabled) {
      const devices = await all<{ token: string }>(this.db, "SELECT token FROM push_devices WHERE user_id = $1", [row.user_id]);
      const data = Object.fromEntries(Object.entries(row.data).map(([k, v]) => [k, String(v)]));
      let pushed = false;
      for (const dev of devices) {
        try {
          await this.push.send(dev.token, row.title, row.body, data);
          pushed = true;
        } catch (e) {
          this.log.warn(`push failed: ${(e as Error).message}`);
        }
      }
      if (pushed) channels.push("push");
    }
    // the optional extra channel carries service messages only, so a promotion can never cost the student an SMS
    if (prefs.extraChannel && row.category === "service" && user.phone) {
      try {
        await this.sms.send(user.phone, `A1 Squad: ${row.title}. ${row.body}`.slice(0, 300), { channel: prefs.extraChannel });
        channels.push(prefs.extraChannel);
      } catch (e) {
        this.log.warn(`${prefs.extraChannel} failed: ${(e as Error).message}`);
      }
    }
    await this.db.query("UPDATE notifications SET channels = $2 WHERE id = $1", [row.id, channels]);
    return "sent";
  }

  /** Send what is due. Promotions go in a fixed order so the one allowed per day is the most useful one. */
  private async flush(now: Date) {
    const due = await all<Row>(
      this.db,
      `SELECT id, user_id, kind, category, title, body, data, scheduled_for, attempts FROM notifications
       WHERE status = 'queued' AND scheduled_for <= $1
       ORDER BY CASE kind WHEN 'comeback' THEN 0 WHEN 'exam_countdown' THEN 1 ELSE 0 END, scheduled_for, id LIMIT 1000`,
      [now],
    );
    const out = { sent: 0, skipped: 0, deferred: 0, failed: 0 };
    for (const row of due) {
      try {
        out[await this.deliver(row, now)]++;
      } catch (e) {
        this.log.warn(`could not deliver ${row.id}: ${(e as Error).message}`);
        const failed = row.attempts + 1 >= MAX_ATTEMPTS;
        await this.db.query("UPDATE notifications SET attempts = attempts + 1, status = CASE WHEN $2 THEN 'failed' ELSE status END WHERE id = $1 AND status = 'queued'", [row.id, failed]);
        out.failed++;
      }
    }
    return out;
  }

  /**
   * The scheduler tick (every few minutes). Creates what is due, then delivers it. Safe to run as often as you like:
   * messages are de-duplicated, and a run that overlaps another does nothing.
   * `all` forces the slower scans, which otherwise run about once an hour.
   */
  async runDue(opts: { all?: boolean } = {}) {
    const now = this.clock.now();
    if (this.running) return { skipped: true as const };
    this.running = true;
    try {
      const created: Record<string, number> = {};
      created.reminders = await this.scanReminders(now);
      created.streaks = await this.scanStreaks(now);
      created.due = await this.scanDue(now);
      if (opts.all || now.getTime() - this.lastHeavy >= HEAVY_EVERY_MS) {
        this.lastHeavy = now.getTime();
        created.comebacks = await this.scanComebacks(now);
        created.results = await this.scanChallengeResults(now);
        created.countdowns = await this.scanCountdowns(now);
      }
      return { skipped: false as const, created, delivered: await this.flush(now) };
    } finally {
      this.running = false;
    }
  }
}
