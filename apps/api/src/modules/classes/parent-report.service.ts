import { Inject, Injectable } from "@nestjs/common";
import { ExamId, addLagosDays, lagosDay, lagosDayStart } from "@a1/core";
import { DB, Db, all, one } from "../../db/db";
import { AuthUser } from "../../common/auth";
import { AppConfig, CONFIG, CLOCK, Clock, EMAIL, EmailProvider, SMS, SmsProvider } from "../../common/platform";
import { forbidden, notFound } from "../../common/errors";
import { EntitlementService } from "../billing/entitlement.service";
import { ReportService } from "../reports/report.service";
import { dayString } from "../billing/pass.service";

export interface WeekSummary {
  weekStart: string;
  student: { id: string; nickname: string };
  questions: number;
  correct: number;
  accuracyPercent: number | null;
  activeDays: number;
  tests: { kind: string; percent: number; takenAt: Date }[];
  exam: ExamId | null;
  predicted: { low: number; mid: number; high: number } | null;
  readiness: string | null;
  weakTopics: { topic: string; subject: string }[];
  beta: true;
}

/** Monday (Lagos) of the week containing this Lagos day. */
export function mondayOf(day: string): string {
  const dow = new Date(`${day}T00:00:00Z`).getUTCDay(); // 0 = Sunday
  return addLagosDays(day, -((dow + 6) % 7));
}

/**
 * The week to report on, if it is time: Sunday 18:00-21:59 Lagos for the week ending that day, or from Monday 06:00
 * for the week that just ended (a catch-up). Never inside quiet hours (22:00-06:00).
 */
export function dueWeek(now: Date): string | null {
  const day = lagosDay(now);
  const hour = Number(new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hour12: false, timeZone: "Africa/Lagos" }).format(now)) % 24;
  const dow = new Date(`${day}T00:00:00Z`).getUTCDay();
  if (dow === 0 && hour >= 18 && hour < 22) return mondayOf(day);
  if (dow === 1 && hour >= 6) return addLagosDays(mondayOf(day), -7);
  return null;
}

/** Parent's view of their child (R1.9): an overview now, and a weekly report that the child is told about. */
@Injectable()
export class ParentReportService {
  constructor(
    @Inject(DB) private db: Db,
    @Inject(CLOCK) private clock: Clock,
    @Inject(CONFIG) private config: AppConfig,
    @Inject(SMS) private sms: SmsProvider,
    @Inject(EMAIL) private email: EmailProvider,
    @Inject(ReportService) private reports: ReportService,
    @Inject(EntitlementService) private ent: EntitlementService,
  ) {}

  private async linked(parent: AuthUser, studentId: string) {
    const link = await one(this.db, "SELECT 1 FROM parent_links WHERE parent_id = $1 AND student_id = $2 AND status = 'active'", [parent.id, studentId]);
    if (!link) return forbidden("You are not linked to this student.");
  }

  // ------------------------------------------------------------ the week

  async summary(studentId: string, weekStart: string): Promise<WeekSummary> {
    const student = (await one<{ id: string; nickname: string }>(this.db, "SELECT id, nickname FROM users WHERE id = $1", [studentId]))!;
    const from = lagosDayStart(weekStart);
    const to = lagosDayStart(addLagosDays(weekStart, 7));
    const a = (
      await one<{ questions: string; correct: string; days: string }>(
        this.db,
        `SELECT count(*) AS questions, count(*) FILTER (WHERE correct) AS correct, count(DISTINCT (created_at AT TIME ZONE 'Africa/Lagos')::date) AS days
         FROM attempts WHERE student_id = $1 AND created_at >= $2 AND created_at < $3`,
        [studentId, from, to],
      )
    )!;
    const tests = await all<{ kind: string; taken_at: Date; overall_percent: string }>(
      this.db,
      "SELECT kind, taken_at, overall_percent FROM session_results WHERE student_id = $1 AND taken_at >= $2 AND taken_at < $3 ORDER BY taken_at",
      [studentId, from, to],
    );
    const primary = await one<{ code: ExamId; exam_id: string }>(
      this.db,
      `SELECT e.code, e.id AS exam_id FROM student_exams se JOIN exam_editions ed ON ed.id = se.exam_edition_id JOIN exams e ON e.id = ed.exam_id
       WHERE se.student_id = $1 ORDER BY se.is_primary DESC, e.code LIMIT 1`,
      [studentId],
    );
    let predicted: WeekSummary["predicted"] = null;
    let readiness: string | null = null;
    let weak: WeekSummary["weakTopics"] = [];
    if (primary) {
      const s = await this.reports.standing(studentId, primary.code);
      // what the child's plan includes decides what the parent is shown
      if (s.forecast.status === "ok" && s.forecast.kind === "utme_scaled" && (await this.ent.can(studentId, "prediction", primary.exam_id))) predicted = { low: s.forecast.low, mid: s.forecast.mid, high: s.forecast.high };
      if (await this.ent.can(studentId, "readiness_report", primary.exam_id)) readiness = s.readiness.level;
      weak = s.weakTopics.slice(0, 3).map((w) => ({ topic: w.topic, subject: w.subject }));
    }
    const questions = Number(a.questions);
    return {
      weekStart,
      student,
      questions,
      correct: Number(a.correct),
      accuracyPercent: questions ? Math.round((Number(a.correct) / questions) * 100) : null,
      activeDays: Number(a.days),
      tests: tests.map((t) => ({ kind: t.kind, percent: Number(t.overall_percent), takenAt: t.taken_at })),
      exam: primary?.code ?? null,
      predicted,
      readiness,
      weakTopics: weak,
      beta: true,
    };
  }

  /** On demand, for a linked parent: this week so far. */
  async overview(parent: AuthUser, studentId: string) {
    await this.linked(parent, studentId);
    return this.summary(studentId, mondayOf(lagosDay(this.clock.now())));
  }

  private text(s: WeekSummary, url: string): string {
    const parts = [
      s.questions === 0 ? `${s.student.nickname} did not practise on A1 Squad this week. A few minutes a day adds up.` : `${s.student.nickname} answered ${s.questions} questions this week (${s.accuracyPercent}% right) on ${s.activeDays} day${s.activeDays === 1 ? "" : "s"}.`,
    ];
    if (s.predicted) parts.push(`Predicted ${s.exam} range: ${s.predicted.low} to ${s.predicted.high} (beta estimate).`);
    if (s.weakTopics.length) parts.push(`Topics to revisit: ${s.weakTopics.map((w) => w.topic).join(", ")}.`);
    parts.push(`Full report: ${url}`);
    return parts.join(" ");
  }

  // ------------------------------------------------------------ weekly job

  /**
   * Send this week's reports to every parent who may receive them: linked, the child has consented to parent reports,
   * and the child's plan includes the weekly report (a parent can buy it for them). Safe to run often: one report per
   * parent, child and week. Returns how many were sent.
   */
  async runDue(opts: { week?: string } = {}): Promise<{ week: string | null; sent: number }> {
    const now = this.clock.now();
    const week = opts.week ?? dueWeek(now);
    if (!week) return { week: null, sent: 0 };
    const pairs = await all<{ parent_id: string; student_id: string; phone: string | null; email: string | null }>(
      this.db,
      `SELECT pl.parent_id, pl.student_id, p.phone, p.email
       FROM parent_links pl JOIN users p ON p.id = pl.parent_id AND p.deleted_at IS NULL AND p.status = 'active' JOIN users s ON s.id = pl.student_id AND s.deleted_at IS NULL AND s.status = 'active'
       WHERE pl.status = 'active' AND EXISTS (SELECT 1 FROM consents c WHERE c.student_id = pl.student_id AND c.purpose = 'parent_reports' AND c.withdrawn_at IS NULL)
         AND NOT EXISTS (SELECT 1 FROM parent_reports r WHERE r.parent_id = pl.parent_id AND r.student_id = pl.student_id AND r.week_start = $1::date)`,
      [week],
    );
    let sent = 0;
    for (const p of pairs) {
      if (!(await this.ent.can(p.student_id, "parent_weekly_report"))) continue;
      const s = await this.summary(p.student_id, week);
      const channels = ["in_app", ...(p.email ? ["email"] : []), ...(p.phone ? ["sms"] : [])];
      const row = await one<{ id: string }>(
        this.db,
        `INSERT INTO parent_reports (parent_id, student_id, week_start, summary, channels, student_notified_at)
         VALUES ($1,$2,$3::date,$4::jsonb,$5,$6) ON CONFLICT (parent_id, student_id, week_start) DO NOTHING RETURNING id`,
        [p.parent_id, p.student_id, week, JSON.stringify(s), channels, now],
      );
      if (!row) continue;
      const url = `${this.config.PUBLIC_WEB_URL}/parent/reports/${row.id}`;
      const text = this.text(s, url);
      if (p.email) await this.email.send(p.email, `${s.student.nickname}'s week on A1 Squad`, text);
      if (p.phone) await this.sms.send(p.phone, text);
      sent++;
    }
    return { week, sent };
  }

  // ------------------------------------------------------------ reading

  async list(parent: AuthUser) {
    const rows = await all<{ id: string; student_id: string; nickname: string; week_start: Date | string; read_at: Date | null; created_at: Date }>(
      this.db,
      `SELECT r.id, r.student_id, u.nickname, r.week_start, r.read_at, r.created_at FROM parent_reports r JOIN users u ON u.id = r.student_id
       WHERE r.parent_id = $1 ORDER BY r.week_start DESC, u.nickname LIMIT 52`,
      [parent.id],
    );
    return { reports: rows.map((r) => ({ id: r.id, studentId: r.student_id, student: r.nickname, weekStart: dayString(r.week_start), read: r.read_at !== null, sentAt: r.created_at })) };
  }

  async get(parent: AuthUser, id: string) {
    const r = await one<{ id: string; summary: WeekSummary; created_at: Date }>(this.db, "SELECT id, summary, created_at FROM parent_reports WHERE id = $1 AND parent_id = $2", [id, parent.id]);
    if (!r) return notFound("report_not_found");
    await this.db.query("UPDATE parent_reports SET read_at = coalesce(read_at, $2) WHERE id = $1", [id, this.clock.now()]);
    return { id: r.id, sentAt: r.created_at, report: r.summary };
  }

  /** The student can always see which weekly reports went to their parents. */
  async sentAbout(student: AuthUser) {
    const rows = await all<{ week_start: Date | string; parent: string; channels: string[]; created_at: Date }>(
      this.db,
      `SELECT r.week_start, p.nickname AS parent, r.channels, r.created_at FROM parent_reports r JOIN users p ON p.id = r.parent_id
       WHERE r.student_id = $1 ORDER BY r.week_start DESC, p.nickname LIMIT 52`,
      [student.id],
    );
    return { reports: rows.map((r) => ({ weekStart: dayString(r.week_start), to: r.parent, channels: r.channels, sentAt: r.created_at })) };
  }
}
