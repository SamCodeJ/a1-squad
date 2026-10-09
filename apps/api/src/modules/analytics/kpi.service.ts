import { Inject, Injectable } from "@nestjs/common";
import { ExamId, addLagosDays, lagosDay, lagosDayStart } from "@a1/core";
import { badRequest, notFound } from "../../common/errors";
import { CLOCK, Clock } from "../../common/platform";
import { DB, Db, all, one } from "../../db/db";
import { dayString } from "../billing/pass.service";
import { ANALYTICS_EVENTS } from "./analytics.service";

/** The Monday (Lagos) of the week a Lagos day falls in. */
export function mondayOf(day: string): string {
  const dow = new Date(`${day}T00:00:00Z`).getUTCDay(); // 0 = Sunday
  return addLagosDays(day, -((dow + 6) % 7));
}

const PAID = "('success','partially_refunded')";

export interface KpiBucket {
  from: string;
  /** Exclusive. */
  to: string;
  registeredStudents: number;
  newStudents: number;
  weeklyActiveStudents: number;
  diagnosticsCompleted: number;
  mocksCompleted: number;
  drillsCompleted: number;
  payingStudents: number;
  /** Students who have ever paid, as a share of everyone registered (percent, one decimal). */
  freeToPaidPercent: number | null;
  revenueKobo: { passes: number; schools: number; total: number };
  revenueByPlan: { weekly: number; season: number; schoolLicence: number };
  purchases: number;
  /** Pass revenue in the period divided by the students who paid in it. */
  averageRevenuePerPayingStudentKobo: number | null;
  payingSchools: number;
  studentsUnderLicence: number;
  licenceSeatsPurchased: number;
  licenceSeatsUsedPercent: number | null;
  referralSignups: number;
  /** Referral sign-ups per student who was already registered when the period began. */
  newUsersPerExistingUser: number | null;
  averageScoreImprovement: { students: number; percentagePoints: number | null };
  /** Of the students who signed up in the period: how many ever got to each step. */
  funnel: { signedUp: number; diagnostic: number; paywallViewed: number; purchased: number };
  events: Record<string, number>;
}

const n = (v: unknown) => Number(v ?? 0);
const round1 = (v: number) => Math.round(v * 10) / 10;

/** The internal dashboard (R1.14). Figures come from the records of what happened, so they cannot drift from the product. */
@Injectable()
export class KpiService {
  constructor(
    @Inject(DB) private db: Db,
    @Inject(CLOCK) private clock: Clock,
  ) {}

  private async examId(code: ExamId | undefined): Promise<string | null> {
    if (!code) return null;
    const e = await one<{ id: string }>(this.db, "SELECT id FROM exams WHERE code = $1", [code]);
    return e ? e.id : notFound("exam_not_found");
  }

  /** All the numbers for [fromDay, toDay) in Lagos days. `examId` narrows what is exam-specific (activity, tests, passes). */
  async bucket(fromDay: string, toDay: string, examId: string | null): Promise<KpiBucket> {
    const from = lagosDayStart(fromDay);
    const to = lagosDayStart(toDay);
    const lastDay = addLagosDays(toDay, -1);
    const db = this.db;

    const users = (await one<{ total: string; fresh: string; before: string }>(
      db,
      `SELECT count(*) FILTER (WHERE u.created_at < $2) AS total,
              count(*) FILTER (WHERE u.created_at >= $1 AND u.created_at < $2) AS fresh,
              count(*) FILTER (WHERE u.created_at < $1) AS before
       FROM users u JOIN user_roles r ON r.user_id = u.id AND r.role = 'student' WHERE u.deleted_at IS NULL`,
      [from, to],
    ))!;

    const active = n(
      (await one<{ c: string }>(
        db,
        `SELECT count(DISTINCT a.student_id) AS c FROM attempts a JOIN exam_sessions s ON s.id = a.session_id JOIN exam_editions ed ON ed.id = s.exam_edition_id
         WHERE a.created_at >= $1 AND a.created_at < $2 AND ($3::uuid IS NULL OR ed.exam_id = $3)`,
        [from, to, examId],
      ))!.c,
    );

    const tests = (await one<{ d: string; m: string; r: string }>(
      db,
      `SELECT count(*) FILTER (WHERE sr.kind = 'diagnostic') AS d, count(*) FILTER (WHERE sr.kind = 'full_mock') AS m, count(*) FILTER (WHERE sr.kind = 'drill') AS r
       FROM session_results sr JOIN exam_editions ed ON ed.id = sr.exam_edition_id
       WHERE sr.submitted_at >= $1 AND sr.submitted_at < $2 AND ($3::uuid IS NULL OR ed.exam_id = $3)`,
      [from, to, examId],
    ))!;

    const byPlan = await all<{ plan: string; purchases: string; payers: string; revenue: string }>(
      db,
      `SELECT plan, count(*) AS purchases, count(DISTINCT student_id) AS payers, coalesce(sum(amount_kobo - refunded_kobo), 0) AS revenue
       FROM payments WHERE purpose = 'pass' AND status IN ${PAID} AND paid_at >= $1 AND paid_at < $2 AND ($3::uuid IS NULL OR exam_id = $3) GROUP BY plan`,
      [from, to, examId],
    );
    const weekly = byPlan.find((r) => r.plan === "weekly");
    const season = byPlan.find((r) => r.plan === "season");
    const payersInPeriod = n(
      (await one<{ c: string }>(db, `SELECT count(DISTINCT student_id) AS c FROM payments WHERE purpose = 'pass' AND status IN ${PAID} AND paid_at >= $1 AND paid_at < $2 AND ($3::uuid IS NULL OR exam_id = $3)`, [from, to, examId]))!.c,
    );
    const passRevenue = n(weekly?.revenue) + n(season?.revenue);
    const schoolRevenue = n((await one<{ r: string }>(db, "SELECT coalesce(sum(amount_kobo), 0) AS r FROM invoices WHERE status = 'paid' AND paid_at >= $1 AND paid_at < $2", [from, to]))!.r);

    const paying = n(
      (await one<{ c: string }>(db, `SELECT count(DISTINCT student_id) AS c FROM payments WHERE purpose = 'pass' AND paid_at IS NOT NULL AND paid_at < $1 AND status <> 'failed' AND ($2::uuid IS NULL OR exam_id = $2)`, [to, examId]))!.c,
    );

    // schools: a licence counts while it is active, paid for (not a free pilot) and covers the last day of the period
    const lic = (await one<{ schools: string; seats: string }>(
      db,
      `SELECT count(DISTINCT school_id) FILTER (WHERE NOT pilot_waiver AND price_per_seat_kobo > 0) AS schools, coalesce(sum(seats_purchased), 0) AS seats
       FROM school_licences WHERE status = 'active' AND created_at < $1 AND period_start <= $2::date AND period_end >= $2::date`,
      [to, lastDay],
    ))!;
    const used = n(
      (await one<{ c: string }>(
        db,
        `SELECT count(*) AS c FROM licence_seats ls JOIN school_licences l ON l.id = ls.licence_id
         WHERE l.status = 'active' AND l.period_start <= $2::date AND l.period_end >= $2::date AND ls.assigned_at < $1 AND (ls.released_at IS NULL OR ls.released_at >= $1)`,
        [to, lastDay],
      ))!.c,
    );

    const referralSignups = n((await one<{ c: string }>(db, "SELECT count(*) AS c FROM referrals WHERE created_at >= $1 AND created_at < $2", [from, to]))!.c);

    const gain = (await one<{ students: string; gain: string | null }>(
      db,
      `WITH m AS (
         SELECT sr.student_id, ed.exam_id, sr.overall_percent::float AS p,
                row_number() OVER (PARTITION BY sr.student_id, ed.exam_id ORDER BY sr.taken_at, sr.session_id) AS rf,
                row_number() OVER (PARTITION BY sr.student_id, ed.exam_id ORDER BY sr.taken_at DESC, sr.session_id DESC) AS rl,
                count(*) OVER (PARTITION BY sr.student_id, ed.exam_id) AS cnt
         FROM session_results sr JOIN exam_editions ed ON ed.id = sr.exam_edition_id
         WHERE sr.kind = 'full_mock' AND sr.eligible_for_prediction AND sr.taken_at < $1 AND ($2::uuid IS NULL OR ed.exam_id = $2))
       SELECT count(*) AS students, avg(g) AS gain FROM (
         SELECT max(p) FILTER (WHERE rl = 1) - max(p) FILTER (WHERE rf = 1) AS g FROM m WHERE cnt >= 2 GROUP BY student_id, exam_id) x`,
      [to, examId],
    ))!;

    const funnel = (await one<{ signed: string; diag: string; paywall: string; bought: string }>(
      db,
      `SELECT count(*) AS signed,
              count(*) FILTER (WHERE EXISTS (SELECT 1 FROM session_results sr WHERE sr.student_id = u.id AND sr.kind = 'diagnostic')) AS diag,
              count(*) FILTER (WHERE EXISTS (SELECT 1 FROM analytics_events e WHERE e.user_id = u.id AND e.event = 'paywall_viewed')) AS paywall,
              count(*) FILTER (WHERE EXISTS (SELECT 1 FROM payments p WHERE p.student_id = u.id AND p.purpose = 'pass' AND p.paid_at IS NOT NULL AND p.status <> 'failed')) AS bought
       FROM users u JOIN user_roles r ON r.user_id = u.id AND r.role = 'student' WHERE u.deleted_at IS NULL AND u.created_at >= $1 AND u.created_at < $2`,
      [from, to],
    ))!;

    const eventRows = await all<{ event: string; c: string }>(db, "SELECT event, count(*) AS c FROM analytics_events WHERE at >= $1 AND at < $2 GROUP BY event", [from, to]);
    const events: Record<string, number> = Object.fromEntries(ANALYTICS_EVENTS.map((e) => [e, 0]));
    for (const r of eventRows) events[r.event] = n(r.c);

    const registered = n(users.total);
    const seats = n(lic.seats);
    return {
      from: fromDay,
      to: toDay,
      registeredStudents: registered,
      newStudents: n(users.fresh),
      weeklyActiveStudents: active,
      diagnosticsCompleted: n(tests.d),
      mocksCompleted: n(tests.m),
      drillsCompleted: n(tests.r),
      payingStudents: paying,
      freeToPaidPercent: registered ? round1((paying / registered) * 100) : null,
      revenueKobo: { passes: passRevenue, schools: schoolRevenue, total: passRevenue + schoolRevenue },
      revenueByPlan: { weekly: n(weekly?.revenue), season: n(season?.revenue), schoolLicence: schoolRevenue },
      purchases: n(weekly?.purchases) + n(season?.purchases),
      averageRevenuePerPayingStudentKobo: payersInPeriod ? Math.round(passRevenue / payersInPeriod) : null,
      payingSchools: n(lic.schools),
      studentsUnderLicence: used,
      licenceSeatsPurchased: seats,
      licenceSeatsUsedPercent: seats ? round1((used / seats) * 100) : null,
      referralSignups,
      newUsersPerExistingUser: n(users.before) ? Math.round((referralSignups / n(users.before)) * 1000) / 1000 : null,
      averageScoreImprovement: { students: n(gain.students), percentagePoints: gain.gain === null ? null : round1(Number(gain.gain)) },
      funnel: { signedUp: n(funnel.signed), diagnostic: n(funnel.diag), paywallViewed: n(funnel.paywall), purchased: n(funnel.bought) },
      events,
    };
  }

  /** One column per Lagos week (Monday to Sunday), oldest first, ending with the week that contains `until` (default today). */
  async weekly(opts: { weeks?: number; until?: string; exam?: ExamId } = {}) {
    const weeks = Math.min(Math.max(opts.weeks ?? 12, 1), 52);
    const examId = await this.examId(opts.exam);
    const thisMonday = mondayOf(opts.until ?? lagosDay(this.clock.now()));
    const out: KpiBucket[] = [];
    for (let i = weeks - 1; i >= 0; i--) {
      const start = addLagosDays(thisMonday, -7 * i);
      out.push(await this.bucket(start, addLagosDays(start, 7), examId));
    }
    return { exam: opts.exam ?? null, weeks: out };
  }

  /** The same figures over a whole season (from its first day to its last), for the exam it belongs to. */
  async season(exam: ExamId, seasonId?: string) {
    const examId = (await this.examId(exam))!;
    const s = seasonId
      ? await one<{ id: string; starts_on: Date | string; ends_on: Date | string }>(this.db, "SELECT s.id, s.starts_on, s.ends_on FROM seasons s JOIN exam_editions ed ON ed.id = s.exam_edition_id WHERE s.id = $1 AND ed.exam_id = $2", [seasonId, examId])
      : await one<{ id: string; starts_on: Date | string; ends_on: Date | string }>(
          this.db,
          `SELECT s.id, s.starts_on, s.ends_on FROM seasons s JOIN exam_editions ed ON ed.id = s.exam_edition_id
           WHERE ed.exam_id = $1 ORDER BY (s.starts_on <= $2::date AND s.ends_on >= $2::date) DESC, s.starts_on DESC LIMIT 1`,
          [examId, lagosDay(this.clock.now())],
        );
    if (!s) return notFound("no_season");
    const startsOn = dayString(s.starts_on);
    const endsOn = dayString(s.ends_on);
    if (endsOn < startsOn) return badRequest("season_invalid", "The season ends before it starts.");
    return { exam, seasonId: s.id, startsOn, endsOn, totals: await this.bucket(startsOn, addLagosDays(endsOn, 1), examId) };
  }
}
