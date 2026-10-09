import { Inject, Injectable } from "@nestjs/common";
import {
  ExamId,
  Forecast,
  ForecastSample,
  ReviewItem,
  forecast,
  gapToTarget,
  isOnBrandTone,
  lagosDay,
  readiness,
  readinessMessage,
  weakTopics,
} from "@a1/core";
import { DB, Db, all, one } from "../../db/db";
import { AuthUser } from "../../common/auth";
import { CLOCK, Clock } from "../../common/platform";
import { notFound } from "../../common/errors";
import { ExamCatalog } from "../exams/exam-catalog.service";
import { SessionService } from "../sessions/session.service";
import { EntitlementService } from "../billing/entitlement.service";
import { ReadinessPdfData, renderReadinessPdf } from "./pdf";
import { TargetService } from "./target.service";

interface ResultRow {
  session_id: string;
  kind: "full_mock" | "diagnostic";
  taken_at: Date;
  supervised: boolean;
  overall_percent: string;
  adjusted_percent: string | null;
  subjects: { code: string; percent: number }[];
  adjusted_subjects: { code: string; percent: number }[] | null;
  eligible_for_prediction: boolean;
}

const KIND_LABEL = { full_mock: "Full mock", diagnostic: "Diagnostic" } as const;

@Injectable()
export class ReportService {
  constructor(
    @Inject(DB) private db: Db,
    @Inject(CLOCK) private clock: Clock,
    @Inject(ExamCatalog) private catalog: ExamCatalog,
    @Inject(SessionService) private sessions: SessionService,
    @Inject(TargetService) private targets: TargetService,
    @Inject(EntitlementService) private ent: EntitlementService,
  ) {}

  private async topicNames(ids: string[]): Promise<Map<string, string>> {
    if (ids.length === 0) return new Map();
    const rows = await all<{ id: string; name: string }>(this.db, "SELECT id, name FROM topics WHERE id = ANY($1::uuid[])", [ids]);
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  // ------------------------------------------------------------ one finished test

  /** The full report for one finished test: marks lost per topic, weak topics by marks recoverable, time management. */
  async resultReport(student: AuthUser, sessionId: string) {
    const base = await this.sessions.result(student, sessionId); // 404 unless it is the student's own, finished test
    const meta = await one<{ exam_edition_id: string; kind: string }>(this.db, "SELECT exam_edition_id, kind FROM exam_sessions WHERE id = $1", [sessionId]);
    const edition = await this.catalog.getByEditionId(meta!.exam_edition_id);
    const items = await all<ReviewItem & { question_id: string }>(
      this.db,
      `SELECT sq.question_id AS "questionId", sq.subject, sq.topic_id AS "topicId", v.difficulty, coalesce(sa.selected_option = v.correct_index, false) AS correct
       FROM session_questions sq JOIN question_versions v ON v.id = sq.question_version_id
       LEFT JOIN session_answers sa ON sa.session_id = sq.session_id AND sa.question_id = sq.question_id
       WHERE sq.session_id = $1`,
      [sessionId],
    );
    const weak = weakTopics(edition.config, items);
    const names = await this.topicNames([...new Set([...base.result.topicLoss.map((t) => t.topicId), ...weak.map((w) => w.topicId)])]);
    const adj = await one<{ adjusted_percent: string | null; adjusted_subjects: unknown }>(this.db, "SELECT adjusted_percent, adjusted_subjects FROM session_results WHERE session_id = $1", [sessionId]);

    // Free plan: the score and the top 3 weak topics. Paid plans: the full report.
    const full = await this.ent.can(student.id, "full_topic_report", edition.examId);
    const limits = await this.ent.limits();
    const plan = await this.ent.planFor(student.id, edition.examId);
    const shown = full ? 10 : limits[plan].topicReportTopics ?? 3;
    const topicLoss = base.result.topicLoss.map((t) => ({ ...t, topic: names.get(t.topicId) ?? "Topic" }));
    return {
      session: base.session,
      result: {
        ...base.result,
        topicLoss: full ? topicLoss : topicLoss.slice(0, shown),
        difficultyAdjustedPercent: adj?.adjusted_percent == null ? null : Number(adj.adjusted_percent),
        difficultyAdjustedSubjects: adj?.adjusted_subjects ?? null,
      },
      weakTopics: weak.slice(0, shown).map((w) => ({ ...w, topic: names.get(w.topicId) ?? "Topic" })),
      timeManagement: full ? base.timeManagement : null,
      locked: full ? null : { ...this.ent.locked("full_topic_report"), hidden: ["all_weak_topics", "time_management", "worked_solutions"], moreWeakTopics: Math.max(0, weak.length - shown) },
      mistakes: items.filter((i) => !i.correct).length,
    };
  }

  // ------------------------------------------------------------ prediction

  private async samples(studentId: string, examId: string): Promise<ForecastSample[]> {
    const rows = await all<ResultRow>(
      this.db,
      `SELECT r.session_id, r.kind, r.taken_at, r.supervised, r.overall_percent, r.adjusted_percent, r.subjects, r.adjusted_subjects, r.eligible_for_prediction
       FROM session_results r JOIN exam_editions ed ON ed.id = r.exam_edition_id
       WHERE r.student_id = $1 AND ed.exam_id = $2 AND ((r.kind = 'full_mock' AND r.eligible_for_prediction) OR r.kind = 'diagnostic')
       ORDER BY r.taken_at DESC LIMIT 20`,
      [studentId, examId],
    );
    return rows.map((r) => ({
      sessionId: r.session_id,
      kind: r.kind,
      takenAt: r.taken_at,
      supervised: r.supervised,
      overallPercent: Number(r.adjusted_percent ?? r.overall_percent),
      subjects: (r.adjusted_subjects ?? r.subjects).map((s) => ({ code: s.code, percent: Number(s.percent) })),
    }));
  }

  private async snapshot(studentId: string, editionId: string, f: Forecast) {
    if (f.status !== "ok" || f.basis === "none") return;
    const ids = [...f.usedSessionIds].sort();
    const last = await one<{ based_on: string[] }>(this.db, "SELECT based_on FROM predictions WHERE student_id = $1 AND exam_edition_id = $2 ORDER BY created_at DESC, id DESC LIMIT 1", [studentId, editionId]);
    if (last && [...last.based_on].sort().join() === ids.join()) return;
    const range = f.kind === "utme_scaled" ? [f.low, f.mid, f.high] : [null, null, null];
    await this.db.query(
      "INSERT INTO predictions (student_id, exam_edition_id, created_at, basis, low, mid, high, detail, based_on) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::uuid[])",
      [studentId, editionId, this.clock.now(), f.basis, range[0], range[1], range[2], JSON.stringify(f), f.usedSessionIds],
    );
  }

  /** Beta predicted range, gap to the student's target and readiness verdict. */
  async prediction(student: AuthUser, examCode: ExamId) {
    const edition = await this.catalog.getActive(examCode);
    const target = await this.targets.get(student.id, examCode);
    // The predicted score is a paid feature; the free plan sees an honest prompt instead of a range.
    if (!(await this.ent.can(student.id, "prediction", edition.examId))) return { exam: examCode, beta: true, ...this.ent.locked("prediction"), target };

    const samples = await this.samples(student.id, edition.examId);
    const f = forecast(edition.config, samples, this.clock.now());
    const t = target ? { score: target.score } : null;
    await this.snapshot(student.id, edition.editionId, f);
    // the Ready / Ready with work / High risk verdict belongs to the Season Pass and School Licence
    const withVerdict = await this.ent.can(student.id, "readiness_report", edition.examId);
    const verdict = withVerdict ? readiness(edition.config, f, t) : null;
    return {
      exam: examCode,
      locked: false as const,
      beta: true,
      prediction: f,
      target,
      gap: gapToTarget(edition.config, f, t),
      readiness: verdict,
      readinessMessage: verdict && verdict.level !== "not_enough_data" ? readinessMessage(verdict.level) : null,
      readinessLocked: withVerdict ? null : this.ent.locked("readiness_report"),
    };
  }

  /** Predictions the student has been shown so far, oldest first - for the progress line. */
  async predictionHistory(student: AuthUser, examCode: ExamId) {
    const edition = await this.catalog.getActive(examCode);
    await this.ent.require(student.id, "prediction_trend", edition.examId);
    const rows = await all<{ created_at: Date; basis: string; low: string | null; mid: string | null; high: string | null }>(
      this.db,
      "SELECT created_at, basis, low, mid, high FROM predictions WHERE student_id = $1 AND exam_edition_id = $2 ORDER BY created_at, id LIMIT 50",
      [student.id, edition.editionId],
    );
    return rows.map((r) => ({ at: r.created_at, basis: r.basis, low: r.low === null ? null : Number(r.low), mid: r.mid === null ? null : Number(r.mid), high: r.high === null ? null : Number(r.high) }));
  }

  // ------------------------------------------------------------ readiness

  /** The topics costing this student the most, from their FIRST attempts across everything they have done. */
  private async overallWeakTopics(studentId: string, examId: string, config: Awaited<ReturnType<ExamCatalog["getActive"]>>["config"]) {
    const items = await all<ReviewItem>(
      this.db,
      `SELECT DISTINCT ON (a.question_id) a.question_id AS "questionId", a.subject, a.topic_id AS "topicId", v.difficulty, a.correct
       FROM attempts a JOIN exam_sessions s ON s.id = a.session_id JOIN exam_editions ed ON ed.id = s.exam_edition_id JOIN question_versions v ON v.id = a.question_version_id
       WHERE a.student_id = $1 AND ed.exam_id = $2 ORDER BY a.question_id, a.id`,
      [studentId, examId],
    );
    const subjects = new Set(config.subjects.map((s) => s.code));
    const weak = weakTopics(config, items.filter((i) => subjects.has(i.subject)));
    const names = await this.topicNames(weak.slice(0, 5).map((w) => w.topicId));
    return weak.slice(0, 5).map((w) => ({ ...w, topic: names.get(w.topicId) ?? "Topic" }));
  }

  /** Season Pass and School Licence. Others get the locked prompt (with how many weak topics are waiting). */
  async readinessReport(student: AuthUser, examCode: ExamId) {
    const edition = await this.catalog.getActive(examCode);
    if (!(await this.ent.can(student.id, "readiness_report", edition.examId))) return { exam: examCode, ...this.ent.locked("readiness_report") };
    const p = await this.prediction(student, examCode);
    if (p.locked !== false || p.readiness === null) return { exam: examCode, ...this.ent.locked("readiness_report") };
    const weak = await this.overallWeakTopics(student.id, edition.examId, edition.config);
    const message = p.readiness.level === "not_enough_data" ? p.readiness.reasons[0]! : readinessMessage(p.readiness.level);
    return { ...p, message, weakTopics: weak };
  }

  /**
   * Where a student stands, for a teacher, school admin or parent dashboard. It is NOT gated by the
   * student's plan (a school licence or a parent's link is what entitles the viewer), so every caller
   * must already have proved the viewer may see this student's results.
   */
  async standing(studentId: string, examCode: ExamId) {
    const edition = await this.catalog.getActive(examCode);
    const target = await this.targets.get(studentId, examCode);
    const f = forecast(edition.config, await this.samples(studentId, edition.examId), this.clock.now());
    const verdict = readiness(edition.config, f, target ? { score: target.score } : null);
    const weak = await this.overallWeakTopics(studentId, edition.examId, edition.config);
    return { forecast: f, target, readiness: verdict, weakTopics: weak };
  }

  // ------------------------------------------------------------ readiness PDF

  /** Builds the PDF now and stores it; the job record lets the app poll the same way a queue would. */
  async createReadinessPdf(student: AuthUser, examCode: ExamId) {
    const now = this.clock.now();
    await this.ent.require(student.id, "pdf_report", (await this.catalog.getActive(examCode)).examId);
    const job = (await this.db.query<{ id: string }>("INSERT INTO report_jobs (student_id, type, status, params, created_at) VALUES ($1,'readiness_pdf','queued',$2::jsonb,$3) RETURNING id", [student.id, JSON.stringify({ exam: examCode }), now])).rows[0]!.id;
    try {
      const edition = await this.catalog.getActive(examCode);
      const r = await this.readinessReport(student, examCode);
      if (!("prediction" in r) || r.readiness === null) throw new Error("readiness report not available on this plan");
      const verdict = r.readiness;
      const nick = (await one<{ nickname: string | null }>(this.db, "SELECT nickname FROM users WHERE id = $1", [student.id]))?.nickname ?? "Student";
      const recent = await all<{ taken_at: Date; kind: "full_mock" | "diagnostic"; overall_percent: string; adjusted_percent: string | null; eligible: boolean }>(
        this.db,
        `SELECT r.taken_at, r.kind, r.overall_percent, r.adjusted_percent, r.eligible_for_prediction AS eligible FROM session_results r JOIN exam_editions ed ON ed.id = r.exam_edition_id
         WHERE r.student_id = $1 AND ed.exam_id = $2 AND r.kind IN ('full_mock','diagnostic') ORDER BY r.taken_at DESC LIMIT 5`,
        [student.id, edition.examId],
      );
      const pr = r.prediction;
      const rangeText = pr.status !== "ok" ? null : pr.kind === "utme_scaled" ? `${pr.low} - ${pr.high} out of ${pr.max} (most likely about ${pr.mid})` : `${pr.credits.min} to ${pr.credits.max} credits; five credits with English and Mathematics: ${pr.benchmark}`;
      const g = r.gap;
      const gapText = g.kind === "utme_scaled" ? (g.gapToMid === 0 ? "Your most likely score is at or above your target." : `About ${Math.round(g.gapToMid)} marks to go to reach your target.`) : null;
      const data: ReadinessPdfData = {
        nickname: nick,
        examName: `${edition.config.name} ${edition.config.year}`,
        generatedOn: lagosDay(now),
        verdictTitle: { ready: "Ready", ready_with_work: "Ready with work", high_risk: "Needs a plan", not_enough_data: "Not enough information yet" }[verdict.level],
        verdictMessage: r.message,
        reasons: verdict.reasons,
        rangeText,
        basisText: pr.status !== "ok" ? "" : pr.basis === "diagnostic" ? "Based on a short diagnostic (early estimate)." : `Based on your ${pr.usedSessionIds.length} most recent full timed mock${pr.usedSessionIds.length === 1 ? "" : "s"}, adjusted for question difficulty.`,
        note: `${pr.status === "ok" ? pr.note : "Your predicted score shows where you are now, not a guarantee."} Beta feature: ranges get sharper with every full mock.`,
        targetText: r.target ? `Target: ${r.target.score}${r.target.institution ? ` (${r.target.institution}${r.target.course ? `, ${r.target.course}` : ""})` : ""}` : null,
        gapText,
        mocks: recent.map((m) => ({ date: lagosDay(m.taken_at), kind: KIND_LABEL[m.kind], percent: Number(m.adjusted_percent ?? m.overall_percent), counts: m.eligible })),
        weakTopics: r.weakTopics.map((w) => ({ name: w.topic, subject: w.subject, accuracy: w.accuracyPercent, recoverable: Math.round(w.marksRecoverable) })),
      };
      // the verdict copy is brand-checked in tests; this is a last guard so a bad string never reaches a parent
      if (![data.verdictMessage, ...data.reasons].every(isOnBrandTone)) throw new Error("off-brand text in report");
      const pdf = await renderReadinessPdf(data);
      await this.db.tx(async (tx) => {
        const rid = (await tx.query<{ id: string }>("INSERT INTO readiness_reports (student_id, exam_edition_id, status, inputs, job_id, created_at) VALUES ($1,$2,$3,$4::jsonb,$5,$6) RETURNING id", [student.id, edition.editionId, verdict.level, JSON.stringify({ prediction: r.prediction, target: r.target, gap: r.gap }), job, now])).rows[0]!.id;
        await tx.query("UPDATE report_jobs SET status = 'done', content = $2, content_type = 'application/pdf', completed_at = $3, params = params || $4::jsonb WHERE id = $1", [job, pdf, this.clock.now(), JSON.stringify({ readinessReportId: rid })]);
      });
    } catch (e) {
      await this.db.query("UPDATE report_jobs SET status = 'failed', error = $2, completed_at = $3 WHERE id = $1", [job, e instanceof Error ? e.message.slice(0, 300) : "failed", this.clock.now()]);
    }
    return this.job(student, job);
  }

  async job(student: AuthUser, id: string) {
    const j = await one<{ id: string; type: string; status: string; created_at: Date; completed_at: Date | null; error: string | null }>(this.db, "SELECT id, type, status, created_at, completed_at, error FROM report_jobs WHERE id = $1 AND student_id = $2", [id, student.id]);
    if (!j) return notFound("job_not_found");
    return { id: j.id, type: j.type, status: j.status, createdAt: j.created_at, completedAt: j.completed_at, error: j.status === "failed" ? "We could not build that report. Please try again." : null, fileUrl: j.status === "done" ? `/reports/jobs/${j.id}/file` : null };
  }

  async jobFile(student: AuthUser, id: string): Promise<{ content: Buffer; contentType: string; filename: string }> {
    const j = await one<{ content: Buffer | Uint8Array | null; content_type: string | null; type: string }>(this.db, "SELECT content, content_type, type FROM report_jobs WHERE id = $1 AND student_id = $2 AND status = 'done'", [id, student.id]);
    if (!j?.content) return notFound("file_not_ready");
    return { content: Buffer.from(j.content), contentType: j.content_type ?? "application/octet-stream", filename: "a1-squad-readiness-report.pdf" };
  }
}
