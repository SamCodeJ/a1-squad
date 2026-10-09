import { Inject, Injectable } from "@nestjs/common";
import { ExamId, addLagosDays, isMinor, lagosDay, lagosDayStart } from "@a1/core";
import { AuthUser } from "../../common/auth";
import { AuditService } from "../../common/audit.service";
import { badRequest, conflict, fail, forbidden, isUniqueViolation, notFound } from "../../common/errors";
import { AppConfig, CLOCK, CONFIG, Clock } from "../../common/platform";
import { DB, Db, all, one } from "../../db/db";
import { AnalyticsService } from "../analytics/analytics.service";
import { AuthService } from "../auth/auth.service";
import { EntitlementService } from "../billing/entitlement.service";
import { dayString } from "../billing/pass.service";
import { ExamCatalog } from "../exams/exam-catalog.service";

/** A photo or screenshot of a result slip. Bigger than this is refused (the app shrinks photos before sending). */
export const MAX_SLIP_BYTES = 3_000_000;
export type SlipType = "image/jpeg" | "image/png" | "image/webp" | "application/pdf";
export interface SubjectResultInput {
  subject: string;
  score?: number | null;
  grade?: string | null;
}

/** What the first bytes of the file say it is. The declared type must agree, so a renamed file is not accepted. */
export function sniffSlip(b: Buffer): SlipType | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (b.length >= 12 && b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  if (b.length >= 5 && b.subarray(0, 5).toString("latin1") === "%PDF-") return "application/pdf";
  return null;
}

/** Overall scores exist for the university-entry exams; per-subject grades for the school-leaving ones. */
const OVERALL_EXAMS: ExamId[] = ["UTME", "POST_UTME"];
const GRADE_EXAMS: ExamId[] = ["WASSCE", "NECO"];

interface SubmissionRow {
  id: string;
  student_id: string;
  exam_id: string;
  exam_year: number;
  status: "pending" | "verified" | "rejected";
  overall_score: number | null;
  subjects: SubjectResultInput[];
  predicted_low: string | null;
  predicted_mid: string | null;
  predicted_high: string | null;
  prediction_at: Date | null;
  submitted_at: Date;
  decided_at: Date | null;
  decision_note: string | null;
  reward_days: number | null;
  exam_code: ExamId;
}

const SELECT = `SELECT r.*, e.code AS exam_code FROM result_submissions r JOIN exams e ON e.id = r.exam_id`;

/**
 * Real results (R1.12). After an exam's results are out, a student may send what they scored with a photo of the
 * slip. We check it by hand, then keep the number next to the predicted range the student last saw. Everyone whose
 * result is verified gets the SAME reward, whatever they scored, so there is no reason to inflate a score.
 */
@Injectable()
export class ResultService {
  constructor(
    @Inject(DB) private db: Db,
    @Inject(CLOCK) private clock: Clock,
    @Inject(CONFIG) private cfg: AppConfig,
    @Inject(ExamCatalog) private catalog: ExamCatalog,
    @Inject(EntitlementService) private ent: EntitlementService,
    @Inject(AuditService) private audit: AuditService,
    @Inject(AnalyticsService) private analytics: AnalyticsService,
    @Inject(AuthService) private auth: AuthService,
  ) {}

  // ------------------------------------------------------------ consent to share a real result

  private async hasConsent(studentId: string, db: Db = this.db) {
    return !!(await one(db, "SELECT 1 FROM consents WHERE student_id = $1 AND purpose = 'results_sharing' AND withdrawn_at IS NULL", [studentId]));
  }

  private async studentIsMinor(studentId: string, db: Db = this.db) {
    const u = await one<{ date_of_birth: Date | null }>(db, "SELECT date_of_birth FROM users WHERE id = $1", [studentId]);
    return !!u?.date_of_birth && isMinor(u.date_of_birth, this.clock.now());
  }

  /** An adult student agrees for themselves, any time (at sign-up time or before the exam). A child's parent agrees through `parentGrant`. */
  async grantConsent(student: AuthUser) {
    if (await this.studentIsMinor(student.id)) return forbidden("A parent or guardian needs to agree to this for you.");
    if (!(await this.hasConsent(student.id))) {
      const policyId = await this.auth.currentPolicyVersionId("privacy");
      await this.db.query(
        `INSERT INTO consents (student_id, purpose, granted_by_type, granted_by_user_id, method, policy_version_id, evidence, granted_at) VALUES ($1,'results_sharing','self',$1,'in_app',$2,'{}'::jsonb,$3)`,
        [student.id, policyId, this.clock.now()],
      );
    }
    await this.analytics.track("consent", student.id, { purpose: "results_sharing", by: "self" });
    return { consent: true };
  }

  async withdrawConsent(student: AuthUser) {
    await this.db.query("UPDATE consents SET withdrawn_at = $2 WHERE student_id = $1 AND purpose = 'results_sharing' AND withdrawn_at IS NULL AND granted_by_user_id = $1", [student.id, this.clock.now()]);
    return { consent: await this.hasConsent(student.id) };
  }

  async parentGrant(parent: AuthUser, studentId: string) {
    const link = await one(this.db, "SELECT 1 FROM parent_links WHERE parent_id = $1 AND student_id = $2 AND status = 'active'", [parent.id, studentId]);
    if (!link) return forbidden("You are not linked to this student.");
    if (!(await this.hasConsent(studentId))) {
      const policyId = await this.auth.currentPolicyVersionId("privacy");
      await this.db.query(
        `INSERT INTO consents (student_id, purpose, granted_by_type, granted_by_user_id, method, policy_version_id, evidence, granted_at) VALUES ($1,'results_sharing','parent',$2,'in_app_parent_account',$3,'{}'::jsonb,$4)`,
        [studentId, parent.id, policyId, this.clock.now()],
      );
    }
    await this.analytics.track("consent", studentId, { purpose: "results_sharing", by: "parent" });
    return { ok: true };
  }

  async parentWithdraw(parent: AuthUser, studentId: string) {
    const link = await one(this.db, "SELECT 1 FROM parent_links WHERE parent_id = $1 AND student_id = $2 AND status = 'active'", [parent.id, studentId]);
    if (!link) return forbidden("You are not linked to this student.");
    await this.db.query("UPDATE consents SET withdrawn_at = $2 WHERE student_id = $1 AND purpose = 'results_sharing' AND withdrawn_at IS NULL", [studentId, this.clock.now()]);
    return { ok: true };
  }

  // ------------------------------------------------------------ the student's view

  private view(r: SubmissionRow) {
    const comparable = r.status === "verified" && r.predicted_low !== null;
    return {
      id: r.id,
      exam: r.exam_code,
      year: r.exam_year,
      status: r.status,
      overallScore: r.overall_score,
      subjects: r.subjects,
      submittedAt: r.submitted_at,
      decidedAt: r.decided_at,
      note: r.status === "rejected" ? r.decision_note : null,
      rewardDays: r.status === "verified" ? r.reward_days : null,
      predicted: r.predicted_low === null ? null : { low: Number(r.predicted_low), mid: Number(r.predicted_mid), high: Number(r.predicted_high), at: r.prediction_at },
      withinPredictedRange: comparable && r.overall_score !== null ? r.overall_score >= Number(r.predicted_low) && r.overall_score <= Number(r.predicted_high) : null,
    };
  }

  /** For each exam the student is preparing for: has the result come out, may they send theirs, and what they sent. */
  async status(student: AuthUser) {
    const today = lagosDay(this.clock.now());
    const consent = await this.hasConsent(student.id);
    const exams = await all<{ code: ExamId; edition_id: string; year: number; released: Date | string | null }>(
      this.db,
      `SELECT e.code, ed.id AS edition_id, ed.year, d.results_released_on AS released
       FROM student_exams se JOIN exam_editions ed ON ed.id = se.exam_edition_id JOIN exams e ON e.id = ed.exam_id LEFT JOIN exam_dates d ON d.exam_edition_id = ed.id
       WHERE se.student_id = $1 ORDER BY e.code`,
      [student.id],
    );
    const subs = await all<SubmissionRow>(this.db, `${SELECT} WHERE r.student_id = $1 ORDER BY r.submitted_at DESC`, [student.id]);
    return {
      consent,
      exams: exams.map((x) => {
        const released = x.released ? dayString(x.released) : null;
        const mine = subs.filter((s) => s.exam_code === x.code && s.exam_year === x.year);
        const live = mine.find((s) => s.status !== "rejected");
        return {
          exam: x.code,
          year: x.year,
          resultsReleasedOn: released,
          open: released !== null && released <= today,
          canSubmit: released !== null && released <= today && !live,
          reward: { days: this.cfg.RESULT_REWARD_DAYS, sameForEveryone: true },
          submission: live ? this.view(live) : null,
          rejected: mine.filter((s) => s.status === "rejected").map((s) => this.view(s)),
        };
      }),
    };
  }

  // ------------------------------------------------------------ sending a result

  private cleanSubjects(exam: ExamId, subjects: SubjectResultInput[]) {
    const seen = new Set<string>();
    return subjects.map((s) => {
      if (seen.has(s.subject)) badRequest("subject_repeated", `${s.subject} is listed twice.`);
      seen.add(s.subject);
      const score = s.score ?? null;
      const grade = s.grade ? s.grade.toUpperCase() : null;
      if (score === null && grade === null) badRequest("subject_empty", `Give a score or a grade for ${s.subject}.`);
      if (score !== null && (score < 0 || score > 100)) badRequest("score_invalid", "A subject score is between 0 and 100.");
      if (grade !== null && !GRADE_EXAMS.includes(exam)) badRequest("grade_not_for_exam", "Grades are for WASSCE and NECO results.");
      return { subject: s.subject, score, grade };
    });
  }

  async submit(
    student: AuthUser,
    input: { exam: ExamId; overallScore?: number | null; subjects?: SubjectResultInput[]; consentConfirmed: boolean; slip: { contentType: SlipType; dataBase64: string } },
  ) {
    if (student.status !== "active") return forbidden("Ask a parent or guardian to confirm your account first.");
    if (!input.consentConfirmed) return badRequest("consent_confirmation_required", "Please confirm that we may keep and use your real result.");
    const now = this.clock.now();
    const edition = await this.catalog.getActive(input.exam);
    const year = edition.config.year;

    const enrolled = await one(this.db, "SELECT 1 FROM student_exams WHERE student_id = $1 AND exam_edition_id = $2", [student.id, edition.editionId]);
    if (!enrolled) return badRequest("not_preparing_for_exam", "You can send a result for an exam you were preparing for on A1 Squad.");
    const d = await one<{ released: Date | string | null; exam_date: Date | string }>(this.db, "SELECT results_released_on AS released, exam_date FROM exam_dates WHERE exam_edition_id = $1", [edition.editionId]);
    const today = lagosDay(now);
    if (!d?.released || dayString(d.released) > today) return fail(409, "results_not_released", "Results for this exam are not out yet. Come back when they are.");

    // the scores
    if (input.overallScore != null && !OVERALL_EXAMS.includes(input.exam)) return badRequest("overall_not_for_exam", "An overall score is for UTME and Post-UTME results. Add each subject instead.");
    const overall = input.overallScore ?? null;
    if (overall !== null && (overall < 0 || overall > 400)) return badRequest("score_invalid", "An overall score is between 0 and 400.");
    const subjects = this.cleanSubjects(input.exam, input.subjects ?? []);
    if (overall === null && subjects.length === 0) return badRequest("result_required", "Enter your overall score or your subject results.");
    if (subjects.length) {
      const known = await all<{ code: string }>(this.db, "SELECT code FROM subjects WHERE code = ANY($1::text[])", [subjects.map((s) => s.subject)]);
      const bad = subjects.find((s) => !known.some((k) => k.code === s.subject));
      if (bad) return badRequest("subject_invalid", `${bad.subject} is not a subject.`);
    }

    // the slip
    const bytes = Buffer.from(input.slip.dataBase64, "base64");
    if (bytes.length === 0 || bytes.length > MAX_SLIP_BYTES) return badRequest("slip_size", `The picture must be under ${Math.floor(MAX_SLIP_BYTES / 1_000_000)} MB. Try a smaller photo.`);
    if (sniffSlip(bytes) !== input.slip.contentType) return badRequest("slip_type", "That file is not a photo (JPEG, PNG, WebP) or PDF.");

    // consent: given before (a parent for a child), or an adult ticking it with this submission
    if (!(await this.hasConsent(student.id))) {
      if (await this.studentIsMinor(student.id)) return forbidden("A parent or guardian needs to agree before you can send your result.");
      await this.grantConsent(student);
    }
    const consentId = (await one<{ id: string }>(this.db, "SELECT id FROM consents WHERE student_id = $1 AND purpose = 'results_sharing' AND withdrawn_at IS NULL ORDER BY granted_at DESC LIMIT 1", [student.id]))!.id;

    // the last forecast the student saw before the exam
    const examEnd = d.exam_date ? lagosDayStart(addLagosDays(dayString(d.exam_date), 1)) : now;
    const pred = await one<{ id: string; low: string | null; mid: string | null; high: string | null; created_at: Date }>(
      this.db,
      "SELECT id, low, mid, high, created_at FROM predictions WHERE student_id = $1 AND exam_edition_id = $2 AND created_at < $3 ORDER BY created_at DESC, id DESC LIMIT 1",
      [student.id, edition.editionId, examEnd],
    );

    try {
      const id = await this.db.tx(async (tx) => {
        const r = await one<{ id: string }>(
          tx,
          `INSERT INTO result_submissions (student_id, exam_id, exam_year, overall_score, subjects, predicted_low, predicted_mid, predicted_high, prediction_id, prediction_at, consent_id, consent_confirmed_at, submitted_at)
           VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9,$10,$11,$12,$12) RETURNING id`,
          [student.id, edition.examId, year, overall, JSON.stringify(subjects), pred?.low ?? null, pred?.mid ?? null, pred?.high ?? null, pred?.id ?? null, pred?.created_at ?? null, consentId, now],
        );
        await tx.query("INSERT INTO result_slips (submission_id, content_type, data, bytes) VALUES ($1,$2,$3,$4)", [r!.id, input.slip.contentType, bytes, bytes.length]);
        return r!.id;
      });
      await this.analytics.track("result_submitted", student.id, { exam: input.exam, hasPrediction: !!pred });
      return { id, status: "pending" as const, message: "Thank you. We check each result by hand and will reward you once it is verified." };
    } catch (e) {
      if (isUniqueViolation(e)) return conflict("already_submitted", "You have already sent a result for this exam.");
      throw e;
    }
  }

  // ------------------------------------------------------------ the admin queue

  async queue(actor: AuthUser, f: { status?: "pending" | "verified" | "rejected"; limit?: number; offset?: number }) {
    const rows = await all<SubmissionRow & { nickname: string; slip_bytes: number | null }>(
      this.db,
      `SELECT r.*, e.code AS exam_code, u.nickname, (SELECT bytes FROM result_slips s WHERE s.submission_id = r.id) AS slip_bytes
       FROM result_submissions r JOIN exams e ON e.id = r.exam_id JOIN users u ON u.id = r.student_id
       WHERE r.status = $1 ORDER BY r.submitted_at, r.id LIMIT $2 OFFSET $3`,
      [f.status ?? "pending", Math.min(f.limit ?? 50, 100), f.offset ?? 0],
    );
    void actor;
    return { items: rows.map((r) => ({ ...this.view(r), studentId: r.student_id, nickname: r.nickname, hasSlip: r.slip_bytes !== null })) };
  }

  /** The slip is personal (it carries a name and an exam number), so every view is written to the audit log. */
  async slip(actor: AuthUser, id: string, ip?: string) {
    const s = await one<{ content_type: SlipType; data: Buffer }>(this.db, "SELECT content_type, data FROM result_slips WHERE submission_id = $1", [id]);
    if (!s) return notFound("slip_not_found");
    await this.audit.record(actor, "admin:moderation:act", { type: "result_slip", id }, { after: { viewed: true } }, ip);
    return { contentType: s.content_type, content: Buffer.from(s.data) };
  }

  /**
   * Verify or reject. Verifying (optionally correcting what the student typed to match the slip) stores the real result
   * and grants the reward, which is the same for everyone. The slip picture is deleted once decided.
   */
  async decide(actor: AuthUser, id: string, d: { decision: "verify" | "reject"; note?: string; overallScore?: number | null; subjects?: SubjectResultInput[] }, ip?: string) {
    if (d.decision === "reject" && !d.note?.trim()) return badRequest("note_required", "Tell the student why, for example that the picture is unclear.");
    const now = this.clock.now();
    const out = await this.db.tx(async (tx) => {
      const r = await one<SubmissionRow>(tx, `${SELECT} WHERE r.id = $1 FOR UPDATE OF r`, [id]);
      if (!r) return notFound("submission_not_found");
      if (r.status !== "pending") return conflict("already_decided", `This result was already ${r.status}.`);

      let overall = r.overall_score;
      let subjects = r.subjects;
      if (d.decision === "verify") {
        if (d.overallScore !== undefined) {
          if (d.overallScore !== null && (!OVERALL_EXAMS.includes(r.exam_code) || d.overallScore < 0 || d.overallScore > 400)) return badRequest("score_invalid", "That overall score is not valid for this exam.");
          overall = d.overallScore;
        }
        if (d.subjects) subjects = this.cleanSubjects(r.exam_code, d.subjects);
        if (overall === null && subjects.length === 0) return badRequest("result_required", "A verified result needs a score or subject results.");
      }

      await tx.query(
        `UPDATE result_submissions SET status = $2, decided_by = $3, decided_at = $4, decision_note = $5, overall_score = $6, subjects = $7::jsonb WHERE id = $1`,
        [id, d.decision === "verify" ? "verified" : "rejected", actor.id, now, d.note?.trim() || null, overall, JSON.stringify(subjects)],
      );
      let rewardDays: number | null = null;
      if (d.decision === "verify") {
        const upsert = (subject: string | null, score: number | null, grade: string | null) =>
          tx.query(
            `INSERT INTO real_results (student_id, exam_id, exam_year, subject, score, grade, source, uploaded_by, submission_id) VALUES ($1,$2,$3,$4,$5,$6,'self_reported',$1,$7)
             ON CONFLICT (student_id, exam_id, exam_year, coalesce(subject, ''), source) DO UPDATE SET score = EXCLUDED.score, grade = EXCLUDED.grade, submission_id = EXCLUDED.submission_id`,
            [r.student_id, r.exam_id, r.exam_year, subject, score, grade, id],
          );
        if (overall !== null) await upsert(null, overall, null);
        for (const s of subjects) await upsert(s.subject, s.score ?? null, s.grade ?? null);

        rewardDays = this.cfg.RESULT_REWARD_DAYS;
        await this.ent.grant({ userId: r.student_id, plan: "weekly", examId: r.exam_id, startsAt: now, expiresAt: new Date(now.getTime() + rewardDays * 86_400_000), source: "admin", sourceRef: `real_result:${id}` }, tx);
        await tx.query("UPDATE result_submissions SET reward_days = $2, rewarded_at = $3 WHERE id = $1", [id, rewardDays, now]);
      }
      // the slip carries personal details; once decided there is no reason to keep the picture
      await tx.query("DELETE FROM result_slips WHERE submission_id = $1", [id]);
      await this.audit.record(
        actor,
        "admin:moderation:act",
        { type: "result_submission", id },
        { before: { status: r.status, overallScore: r.overall_score, subjects: r.subjects }, after: { decision: d.decision, overallScore: overall, subjects, rewardDays, note: d.note ?? null } },
        ip,
        tx,
      );
      return { id, status: d.decision === "verify" ? ("verified" as const) : ("rejected" as const), rewardDays };
    });
    return out;
  }

  /** Predicted range and real result side by side, for checking how good the predictor is. Admin only. */
  async accuracy(actor: AuthUser, exam?: ExamId) {
    void actor;
    const rows = await all<{ code: string; year: number; real: number; low: string; mid: string; high: string }>(
      this.db,
      `SELECT e.code, r.exam_year AS year, r.overall_score AS real, r.predicted_low AS low, r.predicted_mid AS mid, r.predicted_high AS high
       FROM result_submissions r JOIN exams e ON e.id = r.exam_id
       WHERE r.status = 'verified' AND r.overall_score IS NOT NULL AND r.predicted_low IS NOT NULL AND ($1::text IS NULL OR e.code = $1)`,
      [exam ?? null],
    );
    const n = rows.length;
    const within = rows.filter((r) => r.real >= Number(r.low) && r.real <= Number(r.high)).length;
    const err = rows.map((r) => Math.abs(r.real - Number(r.mid)));
    return {
      pairs: n,
      withinRangePercent: n ? Math.round((within / n) * 1000) / 10 : null,
      meanAbsoluteErrorPoints: n ? Math.round((err.reduce((s, v) => s + v, 0) / n) * 10) / 10 : null,
      note: n < 30 ? "Too few results to judge the predictor yet. Keep the beta label." : null,
    };
  }
}
