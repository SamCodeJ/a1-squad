import { Inject, Injectable } from "@nestjs/common";
import { ExamId, checkUserText, validateSubjectSelection } from "@a1/core";
import { DB, Db, all, one } from "../../db/db";
import { AuthUser } from "../../common/auth";
import { badRequest } from "../../common/errors";
import { Edition, ExamCatalog } from "../exams/exam-catalog.service";

export interface ProfileInput {
  classLevel?: "SS1" | "SS2" | "SS3" | "graduate";
  schoolId?: string | null;
  schoolNameFreeText?: string | null;
  dailyMinutes?: number;
  notifyTime?: string | null;
  targetScore?: number | null;
}

@Injectable()
export class ProfileService {
  constructor(@Inject(DB) private db: Db, @Inject(ExamCatalog) private catalog: ExamCatalog) {}

  async update(student: AuthUser, p: ProfileInput) {
    let schoolId = p.schoolId ?? null;
    let free = p.schoolNameFreeText?.trim() || null;
    if (schoolId) {
      const ok = await one(this.db, "SELECT 1 FROM schools WHERE id = $1 AND status = 'active'", [schoolId]);
      if (!ok) return badRequest("school_not_found", "We could not find that school.");
      free = null;
    }
    if (free) {
      if (free.length > 80) return badRequest("school_name_long", "Please use a shorter school name.");
      if (!checkUserText(free).ok) return badRequest("school_name_invalid", "Please enter just the school name.");
      schoolId = null;
    }
    // undefined = leave as is; null = clear
    const sets: string[] = [];
    const vals: unknown[] = [student.id];
    const set = (col: string, v: unknown) => {
      vals.push(v);
      sets.push(`${col} = $${vals.length}`);
    };
    if (p.classLevel !== undefined) set("class_level", p.classLevel);
    if (p.schoolId !== undefined || p.schoolNameFreeText !== undefined) {
      set("school_id", schoolId);
      set("school_name_free_text", free);
    }
    if (p.dailyMinutes !== undefined) set("daily_minutes", p.dailyMinutes);
    if (p.notifyTime !== undefined) set("notify_time", p.notifyTime);
    if (p.targetScore !== undefined) set("target_score", p.targetScore);
    if (sets.length) await this.db.query(`UPDATE student_profiles SET ${sets.join(", ")} WHERE user_id = $1`, vals);
    return { ok: true };
  }

  /** The exams a student is preparing for, with chosen subjects. Replaces the previous selection. */
  async setExams(student: AuthUser, choices: { exam: ExamId; subjects: string[]; primary?: boolean }[]) {
    if (choices.length === 0) return badRequest("exam_required", "Choose at least one exam.");
    if (new Set(choices.map((c) => c.exam)).size !== choices.length) return badRequest("duplicate_exam");
    const resolved: { edition: Edition; subjects: string[]; primary: boolean }[] = [];
    for (const c of choices) {
      const edition = await this.catalog.getActive(c.exam);
      const errors = validateSubjectSelection(edition.config, c.subjects);
      if (errors.length) return badRequest("subjects_invalid", errors.join(" "), { exam: c.exam });
      resolved.push({ edition, subjects: [...new Set(c.subjects)], primary: c.primary === true });
    }
    const primaryIdx = Math.max(0, resolved.findIndex((r) => r.primary));
    await this.db.tx(async (tx) => {
      await tx.query("DELETE FROM student_exams WHERE student_id = $1", [student.id]);
      for (const [i, r] of resolved.entries()) {
        await tx.query("INSERT INTO student_exams (student_id, exam_edition_id, subjects, is_primary) VALUES ($1,$2,$3,$4)", [student.id, r.edition.editionId, r.subjects, i === primaryIdx]);
      }
    });
    return this.getExams(student);
  }

  async getExams(student: AuthUser) {
    return all<{ exam: ExamId; year: number; edition_id: string; subjects: string[]; is_primary: boolean }>(
      this.db,
      `SELECT e.code AS exam, ed.year, ed.id AS edition_id, se.subjects, se.is_primary
       FROM student_exams se JOIN exam_editions ed ON ed.id = se.exam_edition_id JOIN exams e ON e.id = ed.exam_id
       WHERE se.student_id = $1 ORDER BY se.is_primary DESC, e.code`,
      [student.id],
    ).then((rows) => rows.map((r) => ({ exam: r.exam, year: r.year, editionId: r.edition_id, subjects: r.subjects, primary: r.is_primary })));
  }

  /** Public exam list for onboarding screens: structure only, never internal CONFIRM notes. */
  async publicExams() {
    return (await this.catalog.listActive()).map(({ editionId, config }) => ({
      editionId,
      exam: config.id,
      name: config.name,
      year: config.year,
      subjects: config.subjects.map((s) => ({ code: s.code, name: s.name, questions: s.questionCount })),
      requiredSubjects: config.requiredSubjects,
      subjectsPerSitting: config.subjectsPerSitting,
      timeLimitMinutes: config.timeLimitMinutes,
      timeLimitScope: config.timeLimitScope,
    }));
  }
}
