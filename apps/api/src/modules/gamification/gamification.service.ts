import { AnalyticsService } from "../analytics/analytics.service";
import { Inject, Injectable } from "@nestjs/common";
import { createHash } from "node:crypto";
import {
  DAILY_XP_CAP,
  DEFAULT_RANK_TIERS,
  ExamId,
  HINT_COST_POINTS,
  QUALIFYING_SESSION_MIN_ANSWERS,
  RankTier,
  addLagosDays,
  daysUntil,
  isTopicMastered,
  lagosDay,
  lagosDayStart,
  planBudget,
  rankFor,
  rankTierProblems,
  replayStreak,
  spendPointsOnHint,
} from "@a1/core";
import { DB, Db, all, one } from "../../db/db";
import { AuthUser } from "../../common/auth";
import { AuditService } from "../../common/audit.service";
import { CLOCK, Clock } from "../../common/platform";
import { badRequest, conflict, fail, forbidden, notFound } from "../../common/errors";
import { dayString } from "../billing/pass.service";
import { ExamCatalog } from "../exams/exam-catalog.service";
import { XpService } from "../practice/xp.service";

/** Effort rewards seen by the student: XP and rank, streaks, badges, hints, and the home screen that pulls them together. */
@Injectable()
export class GamificationService {
  constructor(
    @Inject(DB) private db: Db,
    @Inject(CLOCK) private clock: Clock,
    @Inject(AuditService) private audit: AuditService,
    @Inject(XpService) private xp: XpService,
    @Inject(ExamCatalog) private catalog: ExamCatalog,
    @Inject(AnalyticsService) private analytics: AnalyticsService,
  ) {}

  // ------------------------------------------------------------ ranks and XP

  async tiers(db: Db = this.db): Promise<RankTier[]> {
    const rows = await all<{ at_xp: number; name: string }>(db, "SELECT at_xp, name FROM rank_tiers ORDER BY at_xp");
    return rows.length ? rows.map((r) => ({ atXp: r.at_xp, name: r.name })) : [...DEFAULT_RANK_TIERS];
  }

  async setTiers(actor: AuthUser, tiers: RankTier[], ip?: string) {
    const clean = tiers.map((t) => ({ atXp: t.atXp, name: t.name.trim() }));
    const problems = rankTierProblems(clean);
    if (problems.length) return badRequest("ranks_invalid", problems[0], { problems });
    return this.db.tx(async (tx) => {
      const before = await this.tiers(tx);
      await tx.query("DELETE FROM rank_tiers");
      for (const [i, t] of clean.entries()) await tx.query("INSERT INTO rank_tiers (position, at_xp, name) VALUES ($1,$2,$3)", [i, t.atXp, t.name]);
      await this.audit.record(actor, "admin:plans:write", { type: "rank_tiers", id: "ranks" }, { before, after: clean }, ip, tx);
      return { ranks: clean };
    });
  }

  async xpSummary(studentId: string) {
    const now = this.clock.now();
    const [total, today, tiers] = await Promise.all([
      this.xp.total(studentId),
      one<{ n: string }>(this.db, "SELECT coalesce(sum(delta),0)::text AS n FROM xp_ledger WHERE student_id = $1 AND lagos_day = $2", [studentId, lagosDay(now)]),
      this.tiers(),
    ]);
    const spent = Number((await one<{ n: string }>(this.db, "SELECT coalesce(sum(amount),0)::text AS n FROM point_spends WHERE student_id = $1", [studentId]))!.n);
    const r = rankFor(total, tiers);
    return {
      totalXp: total,
      todayXp: Number(today!.n),
      dailyCap: DAILY_XP_CAP,
      /** Points available for hints: lifetime XP less what hints have cost. Rank uses lifetime XP, so spending never lowers it. */
      points: total - spent,
      rank: { name: r.rank.name, atXp: r.rank.atXp, progressPercent: r.progressPercent },
      next: r.next ? { name: r.next.name, atXp: r.next.atXp, xpToGo: r.xpToNext } : null,
    };
  }

  // ------------------------------------------------------------ streaks

  /** Lagos days on which the student finished a drill, diagnostic or mock with enough answered questions. */
  async qualifyingDays(studentId: string, db: Db = this.db): Promise<string[]> {
    const rows = await all<{ day: Date | string }>(
      db,
      `SELECT DISTINCT (s.submitted_at AT TIME ZONE 'Africa/Lagos')::date AS day
       FROM exam_sessions s
       WHERE s.student_id = $1 AND s.status IN ('submitted','auto_submitted') AND s.submitted_at IS NOT NULL
         AND (SELECT count(*) FROM attempts a WHERE a.session_id = s.id) >= $2
       ORDER BY 1`,
      [studentId, QUALIFYING_SESSION_MIN_ANSWERS],
    );
    return rows.map((r) => dayString(r.day));
  }

  async streak(studentId: string, db: Db = this.db) {
    return replayStreak(await this.qualifyingDays(studentId, db), this.clock.now());
  }

  // ------------------------------------------------------------ badges

  async badges(studentId: string) {
    const earned = await all<{ badge_code: string; ref: string; label: string; earned_at: Date; description: string }>(
      this.db,
      "SELECT sb.badge_code, sb.ref, sb.label, sb.earned_at, b.description FROM student_badges sb JOIN badges b ON b.code = sb.badge_code WHERE sb.student_id = $1 ORDER BY sb.earned_at DESC, sb.id DESC",
      [studentId],
    );
    const have = new Set(earned.map((e) => e.badge_code));
    const locked = await all<{ code: string; name: string; description: string }>(this.db, "SELECT code, name, description FROM badges WHERE active AND kind = 'milestone' ORDER BY sort_order");
    return {
      earned: earned.map((e) => ({ code: e.badge_code, name: e.label, description: e.description, earnedAt: e.earned_at, topicId: e.ref || null })),
      toEarn: locked.filter((b) => !have.has(b.code)).map((b) => ({ code: b.code, name: b.name, description: b.description })),
    };
  }

  /** Awards whatever the student has now earned. Safe to call at any time and as often as you like. Returns the NEW badges. */
  async evaluateBadges(studentId: string): Promise<{ code: string; name: string }[]> {
    const now = this.clock.now();
    const active = new Set((await all<{ code: string }>(this.db, "SELECT code FROM badges WHERE active")).map((b) => b.code));
    const want: { code: string; ref: string; label: string }[] = [];
    const nameOf = new Map((await all<{ code: string; name: string }>(this.db, "SELECT code, name FROM badges")).map((b) => [b.code, b.name]));
    const add = (code: string, ref = "", label?: string) => {
      if (active.has(code)) want.push({ code, ref, label: label ?? nameOf.get(code) ?? code });
    };

    const done = (await one<{ d: string; dr: string; m: string }>(
      this.db,
      `SELECT count(*) FILTER (WHERE kind = 'diagnostic') AS d, count(*) FILTER (WHERE kind = 'drill') AS dr, count(*) FILTER (WHERE kind = 'full_mock') AS m
       FROM exam_sessions s WHERE s.student_id = $1 AND s.status IN ('submitted','auto_submitted') AND (SELECT count(*) FROM attempts a WHERE a.session_id = s.id) >= $2`,
      [studentId, QUALIFYING_SESSION_MIN_ANSWERS],
    ))!;
    if (Number(done.d) > 0) add("first_diagnostic");
    if (Number(done.dr) > 0) add("first_drill");
    if (Number(done.m) > 0) add("first_mock");

    const topics = await all<{ topic_id: string; topic: string; n: string; c: string }>(
      this.db,
      `WITH first AS (SELECT DISTINCT ON (question_id) question_id, topic_id, correct FROM attempts WHERE student_id = $1 AND server_validated ORDER BY question_id, id)
       SELECT f.topic_id, t.name AS topic, count(*) AS n, count(*) FILTER (WHERE f.correct) AS c FROM first f JOIN topics t ON t.id = f.topic_id GROUP BY f.topic_id, t.name`,
      [studentId],
    );
    if (topics.reduce((s, t) => s + Number(t.c), 0) >= 100) add("correct_100");
    for (const t of topics) if (isTopicMastered(Number(t.n), Number(t.c))) add("topic_mastery", t.topic_id, `${t.topic} Master`);

    const mastered = Number((await one<{ n: string }>(this.db, "SELECT count(*)::text AS n FROM mistake_bank WHERE student_id = $1 AND mastered_at IS NOT NULL", [studentId]))!.n);
    if (mastered >= 5) add("comeback_5");

    const longest = (await this.streak(studentId)).longest;
    if (longest >= 3) add("streak_3");
    if (longest >= 7) add("streak_7");
    if (longest >= 30) add("streak_30");

    const fresh: { code: string; name: string }[] = [];
    for (const w of want) {
      const r = await this.db.query<{ badge_code: string }>(
        "INSERT INTO student_badges (student_id, badge_code, ref, label, earned_at) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING badge_code",
        [studentId, w.code, w.ref, w.label, now],
      );
      if (r.rows.length) fresh.push({ code: w.code, name: w.label });
    }
    for (const f of fresh) if (/^streak_\d+$/.test(f.code)) await this.analytics.track("streak_milestone", studentId, { days: Number(f.code.slice(7)) });
    return fresh;
  }

  // ------------------------------------------------------------ hints

  /**
   * Spend practice points to remove one wrong option. Practice only (never in a mock), 20 points, once per question in a session.
   * Asking again for the same question gives the same answer and costs nothing.
   */
  async hint(student: AuthUser, sessionId: string, questionId: string) {
    const s = await one<{ id: string; kind: string; status: string; seed: string }>(this.db, "SELECT id, kind, status, seed FROM exam_sessions WHERE id = $1 AND student_id = $2", [sessionId, student.id]);
    if (!s) return notFound("session_not_found");
    if (s.kind !== "drill") {
      const refused = spendPointsOnHint(0, "mock");
      if (!refused.ok) return fail(403, refused.reason, "Hints are not available in a mock or diagnostic. They are for practice.");
    }
    if (s.status !== "in_progress") return conflict("session_finished", "This practice has finished.");
    const q = await one<{ option_order: number[]; correct_index: number }>(
      this.db,
      "SELECT sq.option_order, v.correct_index FROM session_questions sq JOIN question_versions v ON v.id = sq.question_version_id WHERE sq.session_id = $1 AND sq.question_id = $2",
      [sessionId, questionId],
    );
    if (!q) return notFound("question_not_in_session");
    const answered = await one(this.db, "SELECT 1 FROM session_answers WHERE session_id = $1 AND question_id = $2 AND selected_option IS NOT NULL", [sessionId, questionId]);
    if (answered) return conflict("already_answered", "You have already answered this question.");
    const wrong = q.option_order.map((orig, pos) => ({ orig, pos })).filter((o) => o.orig !== q.correct_index);
    if (wrong.length < 2) return conflict("no_hint_available", "There is no hint for this question.");
    const pick = wrong[createHash("sha256").update(`${s.seed}|${questionId}|hint`).digest().readUInt32BE() % wrong.length]!;

    const existing = await one(this.db, "SELECT 1 FROM point_spends WHERE session_id = $1 AND question_id = $2 AND reason = 'hint'", [sessionId, questionId]);
    if (existing) return { eliminatedPosition: pick.pos, cost: 0, points: (await this.xpSummary(student.id)).points };

    const now = this.clock.now();
    return this.db.tx(async (tx) => {
      const total = await this.xp.total(student.id, tx);
      const spent = Number((await one<{ n: string }>(tx, "SELECT coalesce(sum(amount),0)::text AS n FROM point_spends WHERE student_id = $1", [student.id]))!.n);
      const r = spendPointsOnHint(total - spent, "drill");
      if (!r.ok) return fail(402, r.reason, `A hint costs ${HINT_COST_POINTS} practice points. Answer a few questions to earn more.`, { cost: HINT_COST_POINTS, points: total - spent });
      const ins = await tx.query("INSERT INTO point_spends (student_id, amount, reason, session_id, question_id, created_at) VALUES ($1,$2,'hint',$3,$4,$5) ON CONFLICT DO NOTHING RETURNING id", [student.id, HINT_COST_POINTS, sessionId, questionId, now]);
      if (ins.rows.length) await tx.query("UPDATE exam_sessions SET hints_used = hints_used + 1 WHERE id = $1", [sessionId]);
      return { eliminatedPosition: pick.pos, cost: ins.rows.length ? HINT_COST_POINTS : 0, points: r.balance };
    });
  }

  // ------------------------------------------------------------ home

  private async primaryExam(studentId: string): Promise<ExamId | null> {
    const r = await one<{ code: ExamId }>(
      this.db,
      "SELECT e.code FROM student_exams se JOIN exam_editions ed ON ed.id = se.exam_edition_id JOIN exams e ON e.id = ed.exam_id WHERE se.student_id = $1 ORDER BY se.is_primary DESC, e.code LIMIT 1",
      [studentId],
    );
    return r?.code ?? null;
  }

  /** The home screen: rank, streak, countdown with a daily target, today's question and recent badges. */
  async home(student: AuthUser, examInput?: ExamId) {
    const now = this.clock.now();
    const exam = examInput ?? (await this.primaryExam(student.id));
    const [xp, streak, badges] = await Promise.all([this.xpSummary(student.id), this.streak(student.id), this.badges(student.id)]);

    const profile = await one<{ daily_minutes: number | null }>(this.db, "SELECT daily_minutes FROM student_profiles WHERE user_id = $1", [student.id]);
    const today = lagosDay(now);
    const answered = Number(
      (await one<{ n: string }>(this.db, "SELECT count(*)::text AS n FROM attempts WHERE student_id = $1 AND created_at >= $2 AND created_at < $3", [student.id, lagosDayStart(today), lagosDayStart(addLagosDays(today, 1))]))!.n,
    );
    const target = planBudget(profile?.daily_minutes ?? null);

    let countdown: { exam: ExamId; examDate: string | null; daysLeft: number | null; note: string | null } | null = null;
    let qotdAnswered: boolean | null = null;
    if (exam) {
      const edition = await this.catalog.getActive(exam);
      const d = await one<{ exam_date: Date | string }>(this.db, "SELECT exam_date FROM exam_dates WHERE exam_edition_id = $1", [edition.editionId]);
      const examDate = d ? dayString(d.exam_date) : null;
      countdown = { exam, examDate, daysLeft: daysUntil(examDate, now), note: examDate ? null : "The exam date has not been announced yet." };
      qotdAnswered = !!(await one(this.db, "SELECT 1 FROM qotd_answers WHERE day = $1::date AND exam_id = $2 AND student_id = $3", [today, edition.examId, student.id]));
    }
    return {
      exam,
      xp,
      streak: { current: streak.current, longest: streak.longest, freezesHeld: streak.freezesHeld, practisedToday: streak.practisedToday, endsTonight: streak.endsTonight },
      countdown,
      dailyTarget: { questions: target, answeredToday: answered, done: answered >= target },
      questionOfTheDay: exam ? { exam, answered: qotdAnswered } : null,
      recentBadges: badges.earned.slice(0, 3),
    };
  }

  // ------------------------------------------------------------ settings

  async setLeaderboardVisibility(student: AuthUser, visible: boolean) {
    await this.db.query("UPDATE student_profiles SET show_on_leaderboards = $2 WHERE user_id = $1", [student.id, visible]);
    return { showOnLeaderboards: visible };
  }

  async getLeaderboardVisibility(student: AuthUser) {
    const r = await one<{ v: boolean }>(this.db, "SELECT show_on_leaderboards AS v FROM student_profiles WHERE user_id = $1", [student.id]);
    return { showOnLeaderboards: r?.v ?? true };
  }

  /** Exam day for the home-screen countdown. Entered by an admin once the exam body announces it. */
  async setExamDate(actor: AuthUser, exam: ExamId, date: string | null, note: string | undefined, ip?: string, resultsReleasedOn?: string | null) {
    const edition = await this.catalog.getActive(exam);
    return this.db.tx(async (tx) => {
      const before = await one<{ exam_date: Date | string; note: string | null }>(tx, "SELECT exam_date, note FROM exam_dates WHERE exam_edition_id = $1", [edition.editionId]);
      if (date === null) await tx.query("DELETE FROM exam_dates WHERE exam_edition_id = $1", [edition.editionId]);
      else {
        await tx.query("INSERT INTO exam_dates (exam_edition_id, exam_date, note) VALUES ($1,$2,$3) ON CONFLICT (exam_edition_id) DO UPDATE SET exam_date = EXCLUDED.exam_date, note = EXCLUDED.note", [edition.editionId, date, note ?? null]);
        // when the exam body publishes results, students may send theirs (R1.12); left alone unless the admin sends it
        if (resultsReleasedOn !== undefined) await tx.query("UPDATE exam_dates SET results_released_on = $2 WHERE exam_edition_id = $1", [edition.editionId, resultsReleasedOn]);
      }
      await this.audit.record(actor, "admin:exams:configure", { type: "exam_date", id: edition.editionId }, { before: before ? { date: dayString(before.exam_date), note: before.note } : null, after: { date, note: note ?? null, resultsReleasedOn: resultsReleasedOn ?? undefined } }, ip, tx);
      return { exam, date };
    });
  }

  /** Students must be active (a parent has confirmed a child's account) to use the social and reward features. */
  requireActive(student: AuthUser) {
    if (student.status !== "active") return forbidden("Ask a parent or guardian to confirm your account first.");
  }
}
