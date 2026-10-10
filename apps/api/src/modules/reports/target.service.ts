import { Inject, Injectable } from "@nestjs/common";
import { ExamId } from "@a1/core";
import { DB, Db, all, one } from "../../db/db";
import { AuthUser, userCan } from "../../common/auth";
import { AuditService } from "../../common/audit.service";
import { CLOCK, Clock } from "../../common/platform";
import { badRequest, conflict, forbidden, isUniqueViolation, notFound } from "../../common/errors";
import { ExamCatalog } from "../exams/exam-catalog.service";

export interface CutoffRow {
  id: string;
  institution: string;
  institutionShort: string | null;
  state: string | null;
  course: string;
  exam: ExamId;
  year: number;
  minScore: number;
  source: string;
}

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (m) => `\\${m}`);

@Injectable()
export class TargetService {
  constructor(@Inject(DB) private db: Db, @Inject(CLOCK) private clock: Clock, @Inject(ExamCatalog) private catalog: ExamCatalog, @Inject(AuditService) private audit: AuditService) {}

  // ------------------------------------------------------------ student side

  /** Search published cut-offs by institution or course. The newest year for each pair is listed first. */
  async search(examCode: ExamId, query: string | undefined, limit = 20): Promise<CutoffRow[]> {
    const q = query?.trim();
    const params: unknown[] = [examCode, Math.min(Math.max(limit, 1), 50)];
    let where = "";
    if (q) {
      params.push(`%${escapeLike(q)}%`);
      where = "AND (i.name ILIKE $3 OR coalesce(i.short_name,'') ILIKE $3 OR c.name ILIKE $3)";
    }
    const rows = await all<{ id: string; institution: string; short_name: string | null; state: string | null; course: string; code: ExamId; year: number; min_score: string; source: string }>(
      this.db,
      `SELECT x.id, i.name AS institution, i.short_name, i.state, c.name AS course, e.code, x.year, x.min_score, x.source
       FROM cutoffs x JOIN institutions i ON i.id = x.institution_id AND i.active JOIN courses c ON c.id = x.course_id AND c.active JOIN exams e ON e.id = x.exam_id
       WHERE e.code = $1 ${where} ORDER BY x.year DESC, i.name, c.name LIMIT $2`,
      params,
    );
    return rows.map((r) => ({ id: r.id, institution: r.institution, institutionShort: r.short_name, state: r.state, course: r.course, exam: r.code, year: r.year, minScore: Number(r.min_score), source: r.source }));
  }

  async get(studentId: string, examCode: ExamId) {
    const r = await one<{ target_score: number; cutoff_id: string | null; institution_name: string | null; course_name: string | null; year: number | null; min_score: string | null; updated_at: Date }>(
      this.db,
      `SELECT t.target_score, t.cutoff_id, t.institution_name, t.course_name, t.updated_at, x.year, x.min_score
       FROM student_targets t JOIN exams e ON e.id = t.exam_id LEFT JOIN cutoffs x ON x.id = t.cutoff_id
       WHERE t.student_id = $1 AND e.code = $2`,
      [studentId, examCode],
    );
    if (!r) return null;
    return {
      exam: examCode,
      score: r.target_score,
      cutoffId: r.cutoff_id,
      institution: r.institution_name,
      course: r.course_name,
      cutoffYear: r.year,
      cutoffMinScore: r.min_score === null ? null : Number(r.min_score),
      updatedAt: r.updated_at,
    };
  }

  /**
   * Set the student's target for an exam. Either pick a published cut-off (the target becomes
   * that cut-off, optionally raised), or enter a score by hand.
   */
  async set(student: AuthUser, input: { exam: ExamId; cutoffId?: string; score?: number }) {
    const edition = await this.catalog.getActive(input.exam);
    const exam = edition.config;
    if (exam.scoring.kind !== "utme_scaled") return badRequest("target_not_supported", "Targets in marks are for UTME-style exams. For WASSCE the goal is five credits including English and Mathematics.");
    const max = exam.scoring.totalMax;
    if (input.cutoffId === undefined && input.score === undefined) return badRequest("target_required", "Pick a cut-off or enter a target score.");

    let cutoff: { id: string; min_score: string; institution: string; course: string; exam_id: string } | undefined;
    if (input.cutoffId) {
      cutoff = await one(
        this.db,
        `SELECT x.id, x.min_score, i.name AS institution, c.name AS course, x.exam_id FROM cutoffs x JOIN institutions i ON i.id = x.institution_id JOIN courses c ON c.id = x.course_id WHERE x.id = $1`,
        [input.cutoffId],
      );
      if (!cutoff || cutoff.exam_id !== edition.examId) return notFound("cutoff_not_found");
    }
    const score = input.score ?? Math.ceil(Number(cutoff!.min_score));
    if (!Number.isInteger(score) || score < 0 || score > max) return badRequest("target_out_of_range", `A target must be between 0 and ${max}.`);
    if (cutoff && score < Number(cutoff.min_score)) return badRequest("below_cutoff", `That is below the ${cutoff.institution} cut-off of ${cutoff.min_score}.`);

    await this.db.tx(async (tx) => {
      await tx.query(
        `INSERT INTO student_targets (student_id, exam_id, cutoff_id, target_score, institution_name, course_name, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (student_id, exam_id) DO UPDATE SET cutoff_id = EXCLUDED.cutoff_id, target_score = EXCLUDED.target_score, institution_name = EXCLUDED.institution_name, course_name = EXCLUDED.course_name, updated_at = EXCLUDED.updated_at`,
        [student.id, edition.examId, cutoff?.id ?? null, score, cutoff?.institution ?? null, cutoff?.course ?? null, this.clock.now()],
      );
      // the profile's headline target follows the student's primary exam
      await tx.query("UPDATE student_profiles SET target_score = $2 WHERE user_id = $1", [student.id, score]);
    });
    return this.get(student.id, input.exam);
  }

  async clear(student: AuthUser, examCode: ExamId) {
    const edition = await this.catalog.getActive(examCode);
    await this.db.query("DELETE FROM student_targets WHERE student_id = $1 AND exam_id = $2", [student.id, edition.examId]);
    return { ok: true };
  }

  // ------------------------------------------------------------ admin CMS (audited)

  async listInstitutions(actor: AuthUser) {
    if (!userCan(actor, "admin:exams:configure")) return forbidden();
    return all<{ id: string; name: string; short_name: string | null; kind: string; state: string | null; active: boolean }>(
      this.db,
      "SELECT id, name, short_name, kind, state, active FROM institutions ORDER BY name",
    );
  }

  async listCourses(actor: AuthUser) {
    if (!userCan(actor, "admin:exams:configure")) return forbidden();
    return all<{ id: string; name: string; active: boolean }>(this.db, "SELECT id, name, active FROM courses ORDER BY name");
  }

  async listAll(actor: AuthUser, f: { exam?: ExamId; q?: string; limit?: number; offset?: number }) {
    if (!userCan(actor, "admin:exams:configure")) return forbidden();
    const params: unknown[] = [];
    const conds: string[] = [];
    if (f.exam) { params.push(f.exam); conds.push(`e.code = $${params.length}`); }
    if (f.q) { params.push(`%${escapeLike(f.q)}%`); conds.push(`(i.name ILIKE $${params.length} OR c.name ILIKE $${params.length})`); }
    params.push(Math.min(f.limit ?? 50, 200), f.offset ?? 0);
    const rows = await all<Record<string, unknown>>(
      this.db,
      `SELECT x.id, i.id AS institution_id, i.name AS institution, c.id AS course_id, c.name AS course, e.code AS exam, x.year, x.min_score::float AS "minScore", x.source, x.updated_at AS "updatedAt"
       FROM cutoffs x JOIN institutions i ON i.id = x.institution_id JOIN courses c ON c.id = x.course_id JOIN exams e ON e.id = x.exam_id
       ${conds.length ? "WHERE " + conds.join(" AND ") : ""} ORDER BY x.year DESC, i.name, c.name LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );
    return rows;
  }

  async saveInstitution(actor: AuthUser, input: { id?: string; name: string; shortName?: string; kind?: string; state?: string; active?: boolean }, ip?: string) {
    if (!userCan(actor, "admin:exams:configure")) return forbidden();
    try {
      return await this.db.tx(async (tx) => {
        let id = input.id;
        let before: unknown;
        if (id) {
          before = await one(tx, "SELECT name, short_name, kind, state, active FROM institutions WHERE id = $1", [id]);
          if (!before) return notFound("institution_not_found");
          await tx.query(
            "UPDATE institutions SET name = $2, short_name = $3, kind = coalesce($4, kind), state = $5, active = coalesce($6, active) WHERE id = $1",
            [id, input.name, input.shortName ?? null, input.kind ?? null, input.state ?? null, input.active ?? null],
          );
        } else {
          id = (await tx.query<{ id: string }>("INSERT INTO institutions (name, short_name, kind, state) VALUES ($1,$2,coalesce($3,'university'),$4) RETURNING id", [input.name, input.shortName ?? null, input.kind ?? null, input.state ?? null])).rows[0]!.id;
        }
        await this.audit.record(actor, "admin:exams:configure", { type: "institution", id }, { before, after: input }, ip, tx);
        return { id };
      });
    } catch (e) {
      if (isUniqueViolation(e)) return conflict("institution_exists", "An institution with that name already exists.");
      throw e;
    }
  }

  async saveCourse(actor: AuthUser, input: { id?: string; name: string; active?: boolean }, ip?: string) {
    if (!userCan(actor, "admin:exams:configure")) return forbidden();
    try {
      return await this.db.tx(async (tx) => {
        let id = input.id;
        let before: unknown;
        if (id) {
          before = await one(tx, "SELECT name, active FROM courses WHERE id = $1", [id]);
          if (!before) return notFound("course_not_found");
          await tx.query("UPDATE courses SET name = $2, active = coalesce($3, active) WHERE id = $1", [id, input.name, input.active ?? null]);
        } else {
          id = (await tx.query<{ id: string }>("INSERT INTO courses (name) VALUES ($1) RETURNING id", [input.name])).rows[0]!.id;
        }
        await this.audit.record(actor, "admin:exams:configure", { type: "course", id }, { before, after: input }, ip, tx);
        return { id };
      });
    } catch (e) {
      if (isUniqueViolation(e)) return conflict("course_exists", "A course with that name already exists.");
      throw e;
    }
  }

  /** Create or update one published cut-off. Every figure carries its source. */
  async saveCutoff(actor: AuthUser, input: { institutionId: string; courseId: string; exam: ExamId; year: number; minScore: number; source: string }, ip?: string) {
    if (!userCan(actor, "admin:exams:configure")) return forbidden();
    const edition = await this.catalog.getActive(input.exam);
    if (edition.config.scoring.kind !== "utme_scaled") return badRequest("cutoff_not_supported", "Cut-offs are held for UTME-style exams.");
    if (input.minScore > edition.config.scoring.totalMax) return badRequest("cutoff_out_of_range", `A cut-off cannot exceed ${edition.config.scoring.totalMax}.`);
    return this.db.tx(async (tx) => {
      const existing = await one<{ id: string; min_score: string; source: string }>(tx, "SELECT id, min_score, source FROM cutoffs WHERE institution_id = $1 AND course_id = $2 AND exam_id = $3 AND year = $4", [input.institutionId, input.courseId, edition.examId, input.year]);
      let id: string;
      try {
        if (existing) {
          id = existing.id;
          await tx.query("UPDATE cutoffs SET min_score = $2, source = $3, published_by = $4, updated_at = $5 WHERE id = $1", [id, input.minScore, input.source, actor.id, this.clock.now()]);
        } else {
          id = (await tx.query<{ id: string }>("INSERT INTO cutoffs (institution_id, course_id, exam_id, year, min_score, source, published_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id", [input.institutionId, input.courseId, edition.examId, input.year, input.minScore, input.source, actor.id])).rows[0]!.id;
        }
      } catch (e) {
        if ((e as { code?: string }).code === "23503") return notFound("institution_or_course_not_found");
        throw e;
      }
      await this.audit.record(actor, "admin:exams:configure", { type: "cutoff", id }, { before: existing ? { minScore: Number(existing.min_score), source: existing.source } : undefined, after: input }, ip, tx);
      return { id, created: !existing };
    });
  }

  async deleteCutoff(actor: AuthUser, id: string, ip?: string) {
    if (!userCan(actor, "admin:exams:configure")) return forbidden();
    return this.db.tx(async (tx) => {
      const cur = await one<{ min_score: string; source: string }>(tx, "DELETE FROM cutoffs WHERE id = $1 RETURNING min_score, source", [id]);
      if (!cur) return notFound("cutoff_not_found");
      await this.audit.record(actor, "admin:exams:configure", { type: "cutoff", id }, { before: { minScore: Number(cur.min_score), source: cur.source } }, ip, tx);
      return { ok: true };
    });
  }
}
