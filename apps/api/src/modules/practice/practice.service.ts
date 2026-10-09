import { AnalyticsService } from "../analytics/analytics.service";
import { Inject, Injectable } from "@nestjs/common";
import { DailyPlanItem, ExamId, PlanTopic, ReviewItem, buildDailyPlan, drillQuota, lagosDay, lagosDayStart, addLagosDays, weakTopics } from "@a1/core";
import { DB, Db, all, one } from "../../db/db";
import { AuthUser, userCan } from "../../common/auth";
import { CLOCK, Clock } from "../../common/platform";
import { badRequest, fail, forbidden, isUniqueViolation, notFound } from "../../common/errors";
import { EntitlementService } from "../billing/entitlement.service";
import { ExamCatalog } from "../exams/exam-catalog.service";
import { SessionService } from "../sessions/session.service";

type StoredItem = DailyPlanItem & { sessionId?: string; doneAt?: string | null };

export const REPORT_CATEGORIES = ["wrong_answer", "typo", "unclear", "image_problem", "inappropriate", "other"] as const;
export type ReportCategory = (typeof REPORT_CATEGORIES)[number];

@Injectable()
export class PracticeService {
  constructor(
    @Inject(DB) private db: Db,
    @Inject(CLOCK) private clock: Clock,
    @Inject(ExamCatalog) private catalog: ExamCatalog,
    @Inject(EntitlementService) private ent: EntitlementService,
    @Inject(SessionService) private sessions: SessionService,
    @Inject(AnalyticsService) private analytics: AnalyticsService,
  ) {}

  // ------------------------------------------------------------ daily plan

  private async chosenSubjects(studentId: string, editionId: string): Promise<string[]> {
    return (await one<{ subjects: string[] }>(this.db, "SELECT subjects FROM student_exams WHERE student_id = $1 AND exam_edition_id = $2", [studentId, editionId]))?.subjects ?? [];
  }

  private async revengeDueCount(studentId: string, examId: string, today: string): Promise<number> {
    const r = await one<{ n: string }>(
      this.db,
      `SELECT count(DISTINCT r.question_id)::text AS n FROM revenge_items r
       WHERE r.student_id = $1 AND r.done_at IS NULL AND r.due_on <= $2
         AND EXISTS (SELECT 1 FROM question_versions v JOIN question_exams qe ON qe.question_version_id = v.id WHERE v.question_id = r.question_id AND v.status = 'approved' AND qe.exam_id = $3)`,
      [studentId, today, examId],
    );
    return Number(r!.n);
  }

  private async planTopics(studentId: string, examCode: ExamId, edition: Awaited<ReturnType<ExamCatalog["getActive"]>>, subjects: string[], now: Date): Promise<PlanTopic[]> {
    const first = await all<ReviewItem>(
      this.db,
      `SELECT DISTINCT ON (a.question_id) a.question_id AS "questionId", a.subject, a.topic_id AS "topicId", v.difficulty, a.correct
       FROM attempts a JOIN exam_sessions s ON s.id = a.session_id JOIN exam_editions ed ON ed.id = s.exam_edition_id JOIN question_versions v ON v.id = a.question_version_id
       WHERE a.student_id = $1 AND ed.exam_id = $2 AND a.subject = ANY($3::text[]) ORDER BY a.question_id, a.id`,
      [studentId, edition.examId, subjects],
    );
    const weak = new Map(weakTopics(edition.config, first).map((w) => [w.topicId, w]));
    const attempted = new Map<string, number>();
    for (const i of first) attempted.set(i.topicId, (attempted.get(i.topicId) ?? 0) + 1);

    const today = lagosDay(now);
    const doneToday = await all<{ topic_id: string; n: string }>(
      this.db,
      "SELECT topic_id, count(*)::text AS n FROM attempts WHERE student_id = $1 AND created_at >= $2 AND created_at < $3 GROUP BY topic_id",
      [studentId, lagosDayStart(today), lagosDayStart(addLagosDays(today, 1))],
    );
    const todayBy = new Map(doneToday.map((r) => [r.topic_id, Number(r.n)]));

    // only topics with enough approved questions for a proper drill (at least 5) are recommended
    const topics = await all<{ id: string; subject: string; weight: string }>(
      this.db,
      `SELECT t.id, t.subject, t.weight::text AS weight FROM topics t
       WHERE t.subject = ANY($2::text[])
         AND (SELECT count(*) FROM question_versions v JOIN question_exams qe ON qe.question_version_id = v.id WHERE v.topic_id = t.id AND v.status = 'approved' AND qe.exam_id = $1) >= 5`,
      [edition.examId, subjects],
    );
    void examCode;
    return topics.map((t) => ({
      topicId: t.id,
      subject: t.subject,
      marksRecoverable: weak.get(t.id)?.marksRecoverable ?? 0,
      attempted: attempted.get(t.id) ?? 0,
      practisedToday: todayBy.get(t.id) ?? 0,
      syllabusWeight: Number(t.weight),
    }));
  }

  private async presentPlan(planId: string, extra: { plan: string; quotaRemaining: number | null }) {
    const p = (await one<{ id: string; lagos_day: string | Date; items: StoredItem[]; total_questions: number; completed_at: Date | null }>(this.db, "SELECT id, lagos_day::text AS lagos_day, items, total_questions, completed_at FROM daily_plans WHERE id = $1", [planId]))!;
    const ids = p.items.map((i) => i.topicId).filter((x): x is string => !!x);
    const names = new Map((ids.length ? await all<{ id: string; name: string }>(this.db, "SELECT id, name FROM topics WHERE id = ANY($1::uuid[])", [ids]) : []).map((r) => [r.id, r.name]));
    return {
      id: p.id,
      day: String(p.lagos_day).slice(0, 10),
      totalQuestions: p.total_questions,
      completed: p.completed_at !== null,
      ...extra,
      items: p.items.map((i, index) => ({ index, kind: i.kind, topicId: i.topicId ?? null, topic: i.topicId ? names.get(i.topicId) ?? "Topic" : null, subject: i.subject ?? null, count: i.count, reason: i.reason, done: !!i.doneAt, sessionId: i.sessionId ?? null })),
    };
  }

  /** Today's plan, created on first request and then kept for the rest of the Lagos day. */
  async plan(student: AuthUser, examCode: ExamId) {
    const edition = await this.catalog.getActive(examCode);
    const now = this.clock.now();
    const today = lagosDay(now);
    const plan = await this.ent.planFor(student.id, edition.examId);
    const limits = await this.ent.limits();
    const quota = drillQuota(plan, await this.sessions.answeredToday(student.id, now), limits);
    const extra = { plan, quotaRemaining: quota.remaining };

    const existing = await one<{ id: string }>(this.db, "SELECT id FROM daily_plans WHERE student_id = $1 AND exam_id = $2 AND lagos_day = $3", [student.id, edition.examId, today]);
    if (existing) return this.presentPlan(existing.id, extra);

    const subjects = await this.chosenSubjects(student.id, edition.editionId);
    const minutes = (await one<{ daily_minutes: number | null }>(this.db, "SELECT daily_minutes FROM student_profiles WHERE user_id = $1", [student.id]))?.daily_minutes ?? null;
    const topics = subjects.length ? await this.planTopics(student.id, examCode, edition, subjects, now) : [];
    const revengeAllowed = await this.ent.can(student.id, "revenge_rounds", edition.examId);
    const built = buildDailyPlan({
      dailyMinutes: minutes,
      topics,
      revengeDue: revengeAllowed ? await this.revengeDueCount(student.id, edition.examId, today) : 0,
      revengeAllowed,
      quotaRemaining: quota.remaining,
    });
    const r = await this.db.query<{ id: string }>(
      `INSERT INTO daily_plans (student_id, exam_id, lagos_day, items, total_questions, created_at) VALUES ($1,$2,$3,$4::jsonb,$5,$6)
       ON CONFLICT (student_id, exam_id, lagos_day) DO UPDATE SET student_id = daily_plans.student_id RETURNING id`,
      [student.id, edition.examId, today, JSON.stringify(built.items), built.totalQuestions, now],
    );
    return this.presentPlan(r.rows[0]!.id, extra);
  }

  async startPlanItem(student: AuthUser, examCode: ExamId, index: number) {
    const current = await this.plan(student, examCode);
    const item = current.items[index];
    if (!item) return notFound("plan_item_not_found");
    if (item.done) return fail(409, "plan_item_done", "You already finished this one. Nice work.");
    const ref = { id: current.id, item: index };
    const started =
      item.kind === "revenge"
        ? await this.startRevenge(student, examCode, item.count, ref)
        : await this.sessions.start(student, { kind: "drill", exam: examCode, subjects: [item.subject!], topicId: item.topicId!, count: item.count, purpose: "plan", plan: ref });
    await this.db.query("UPDATE daily_plans SET items = jsonb_set(items, ARRAY[$2::text, 'sessionId'], to_jsonb($3::text)) WHERE id = $1", [current.id, String(index), started.session.id]);
    return started;
  }

  // ------------------------------------------------------------ revenge rounds (paid)

  async revenge(student: AuthUser, examCode: ExamId) {
    const edition = await this.catalog.getActive(examCode);
    const today = lagosDay(this.clock.now());
    const scheduled = await one<{ n: string; upcoming: string }>(
      this.db,
      "SELECT count(DISTINCT question_id)::text AS n, count(DISTINCT question_id) FILTER (WHERE due_on > $2)::text AS upcoming FROM revenge_items WHERE student_id = $1 AND done_at IS NULL",
      [student.id, today],
    );
    if (!(await this.ent.can(student.id, "revenge_rounds", edition.examId))) return { ...this.ent.locked("revenge_rounds"), waiting: Number(scheduled!.n) };
    return { locked: false as const, dueToday: await this.revengeDueCount(student.id, edition.examId, today), upcoming: Number(scheduled!.upcoming) };
  }

  async startRevenge(student: AuthUser, examCode: ExamId, count = 10, plan?: { id: string; item: number }) {
    const edition = await this.catalog.getActive(examCode);
    await this.ent.require(student.id, "revenge_rounds", edition.examId);
    const today = lagosDay(this.clock.now());
    const due = await all<{ question_id: string }>(
      this.db,
      `SELECT r.question_id FROM revenge_items r
       WHERE r.student_id = $1 AND r.done_at IS NULL AND r.due_on <= $2
         AND EXISTS (SELECT 1 FROM question_versions v JOIN question_exams qe ON qe.question_version_id = v.id WHERE v.question_id = r.question_id AND v.status = 'approved' AND qe.exam_id = $3)
       GROUP BY r.question_id ORDER BY min(r.due_on), r.question_id LIMIT $4`,
      [student.id, today, edition.examId, Math.min(Math.max(count, 1), 30)],
    );
    return this.sessions.start(student, { kind: "drill", exam: examCode, purpose: "revenge", questionIds: due.map((d) => d.question_id), plan });
  }

  // ------------------------------------------------------------ mistake bank (paid)

  async mistakes(student: AuthUser, f: { subject?: string; topicId?: string; status?: "open" | "mastered" | "all"; limit?: number; offset?: number }) {
    const total = Number((await one<{ n: string }>(this.db, "SELECT count(*)::text AS n FROM mistake_bank WHERE student_id = $1", [student.id]))!.n);
    if (!(await this.ent.can(student.id, "mistake_bank"))) return { ...this.ent.locked("mistake_bank"), saved: total };

    const params: unknown[] = [student.id];
    const conds = ["m.student_id = $1"];
    if (f.subject) { params.push(f.subject); conds.push(`m.subject = $${params.length}`); }
    if (f.topicId) { params.push(f.topicId); conds.push(`m.topic_id = $${params.length}`); }
    if ((f.status ?? "open") === "open") conds.push("m.mastered_at IS NULL");
    if (f.status === "mastered") conds.push("m.mastered_at IS NOT NULL");
    params.push(Math.min(f.limit ?? 20, 50), f.offset ?? 0);
    const rows = await all<{
      question_id: string; subject: string; topic_id: string; topic: string; stem: string; options: string[]; correct_index: number; worked_solution: string | null; option_explanations: (string | null)[] | null;
      last_selected_option: number; wrong_count: number; last_wrong_at: Date; mastered_at: Date | null;
    }>(
      this.db,
      `SELECT m.question_id, m.subject, m.topic_id, t.name AS topic, v.stem, v.options, v.correct_index, v.worked_solution, v.option_explanations, m.last_selected_option, m.wrong_count, m.last_wrong_at, m.mastered_at
       FROM mistake_bank m JOIN question_versions v ON v.id = m.last_question_version_id JOIN topics t ON t.id = m.topic_id
       WHERE ${conds.join(" AND ")} ORDER BY m.last_wrong_at DESC, m.question_id LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );
    return {
      locked: false as const,
      saved: total,
      items: rows.map((r) => ({
        questionId: r.question_id,
        subject: r.subject,
        topicId: r.topic_id,
        topic: r.topic,
        stem: r.stem,
        options: r.options,
        yourAnswerIndex: r.last_selected_option,
        correctIndex: r.correct_index,
        workedSolution: r.worked_solution,
        whyYourAnswerWasWrong: r.option_explanations?.[r.last_selected_option] ?? null,
        timesWrong: r.wrong_count,
        lastWrongAt: r.last_wrong_at,
        mastered: r.mastered_at !== null,
      })),
    };
  }

  async startMistakeRound(student: AuthUser, examCode: ExamId, f: { subject?: string; topicId?: string; count?: number }) {
    const edition = await this.catalog.getActive(examCode);
    await this.ent.require(student.id, "mistake_bank", edition.examId);
    const params: unknown[] = [student.id, edition.examId];
    let extra = "";
    if (f.subject) { params.push(f.subject); extra += ` AND m.subject = $${params.length}`; }
    if (f.topicId) { params.push(f.topicId); extra += ` AND m.topic_id = $${params.length}`; }
    params.push(Math.min(Math.max(f.count ?? 10, 1), 30));
    const rows = await all<{ question_id: string }>(
      this.db,
      `SELECT m.question_id FROM mistake_bank m
       WHERE m.student_id = $1 AND m.mastered_at IS NULL${extra}
         AND EXISTS (SELECT 1 FROM question_versions v JOIN question_exams qe ON qe.question_version_id = v.id WHERE v.question_id = m.question_id AND v.status = 'approved' AND qe.exam_id = $2)
       ORDER BY m.wrong_count DESC, m.last_wrong_at ASC LIMIT $${params.length}`,
      params,
    );
    return this.sessions.start(student, { kind: "drill", exam: examCode, purpose: "mistakes", questionIds: rows.map((r) => r.question_id) });
  }

  // ------------------------------------------------------------ report an error

  /** Any question the student has actually been shown can be reported; one open report per student per question. */
  async reportQuestion(student: AuthUser, questionId: string, input: { category: ReportCategory; detail?: string }) {
    const seen = await one<{ session_id: string }>(
      this.db,
      "SELECT sq.session_id FROM session_questions sq JOIN exam_sessions s ON s.id = sq.session_id WHERE s.student_id = $1 AND sq.question_id = $2 ORDER BY s.started_at DESC LIMIT 1",
      [student.id, questionId],
    );
    if (!seen) return notFound("question_not_found");
    const reason = input.detail?.trim() ? `${input.category}: ${input.detail.trim()}` : input.category;
    try {
      const r = await this.db.query<{ id: string }>(
        "INSERT INTO question_reports (question_id, reporter_id, reason, category, detail, session_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",
        [questionId, student.id, reason.slice(0, 1100), input.category, input.detail?.trim() || null, seen.session_id],
      );
      await this.analytics.track("report_error", student.id, { category: input.category });
      return { ok: true, id: r.rows[0]!.id, alreadyReported: false };
    } catch (e) {
      if (isUniqueViolation(e)) return { ok: true, alreadyReported: true };
      throw e;
    }
  }

  async listReports(actor: AuthUser, f: { status?: "open" | "fixed" | "dismissed"; limit?: number; offset?: number }) {
    if (!userCan(actor, "content:question:review")) return forbidden();
    const rows = await all<Record<string, unknown>>(
      this.db,
      `SELECT r.id, r.question_id AS "questionId", r.category, r.detail, r.status, r.created_at AS "createdAt", r.note,
              (SELECT count(*) FROM question_reports o WHERE o.question_id = r.question_id AND o.status = 'open')::int AS "openForQuestion",
              (SELECT count(DISTINCT o.reporter_id) FROM question_reports o WHERE o.question_id = r.question_id)::int AS "reporters",
              v.stem, v.subject, v.status AS "versionStatus"
       FROM question_reports r
       JOIN LATERAL (SELECT stem, subject, status FROM question_versions WHERE question_id = r.question_id ORDER BY version DESC LIMIT 1) v ON true
       WHERE r.status = $1 ORDER BY "openForQuestion" DESC, r.created_at LIMIT $2 OFFSET $3`,
      [f.status ?? "open", Math.min(f.limit ?? 50, 200), f.offset ?? 0],
    );
    return rows;
  }

  async resolveReport(actor: AuthUser, id: string, status: "fixed" | "dismissed", note?: string) {
    if (!userCan(actor, "content:question:review")) return forbidden();
    const r = await this.db.query("UPDATE question_reports SET status = $2, note = $3, resolved_by = $4, resolved_at = $5 WHERE id = $1 AND status = 'open' RETURNING id", [id, status, note ?? null, actor.id, this.clock.now()]);
    if (r.rows.length === 0) return badRequest("report_not_open", "That report was already handled.");
    return { ok: true };
  }
}
