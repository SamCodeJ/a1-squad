import { Inject, Injectable } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { ExamId, Question, validateQuestion } from "@a1/core";
import { DB, Db, all, one } from "../../db/db";
import { AuthUser, userCan } from "../../common/auth";
import { AuditService } from "../../common/audit.service";
import { badRequest, conflict, forbidden, notFound } from "../../common/errors";
import { CLOCK, Clock } from "../../common/platform";
import { ExamCatalog } from "../exams/exam-catalog.service";

export interface QuestionInput {
  examCodes: ExamId[];
  subject: string;
  topicId: string;
  difficulty: 1 | 2 | 3 | 4 | 5;
  source: { type: "original" } | { type: "past_question"; year: number };
  stem: string;
  options: string[];
  correctIndex: number;
  workedSolution?: string;
  optionExplanations?: (string | null)[];
  skillTopicIds?: string[];
  changeNote?: string;
}

export interface VersionRow {
  id: string;
  question_id: string;
  version: number;
  subject: string;
  topic_id: string;
  difficulty: number;
  source_type: "past_question" | "original";
  source_year: number | null;
  stem: string;
  options: string[];
  correct_index: number;
  worked_solution: string;
  option_explanations: (string | null)[];
  status: "draft" | "in_review" | "approved" | "retired";
  author_id: string;
  reviewer_id: string | null;
  change_note: string | null;
  created_at: Date;
}

@Injectable()
export class ContentService {
  constructor(
    @Inject(DB) private db: Db,
    @Inject(CLOCK) private clock: Clock,
    @Inject(ExamCatalog) private catalog: ExamCatalog,
    @Inject(AuditService) private audit: AuditService,
  ) {}

  private async examCodesOf(versionId: string, db: Db = this.db): Promise<ExamId[]> {
    return (await all<{ code: ExamId }>(db, "SELECT e.code FROM question_exams qe JOIN exams e ON e.id = qe.exam_id WHERE qe.question_version_id = $1 ORDER BY e.code", [versionId])).map((r) => r.code);
  }

  /** Map a stored version to the core `Question` so the same validation runs everywhere. */
  toQuestion(v: VersionRow, examIds: ExamId[], authorId = v.author_id): Question {
    return {
      id: v.question_id,
      examIds,
      subject: v.subject,
      topicId: v.topic_id,
      prerequisiteSkillIds: [],
      difficulty: v.difficulty as Question["difficulty"],
      difficultySource: "reviewer_estimate",
      source: v.source_type === "past_question" ? { type: "past_question", year: v.source_year ?? NaN } : { type: "original" },
      stem: v.stem,
      options: v.options,
      correctOption: v.correct_index,
      workedSolution: v.worked_solution,
      optionExplanations: v.option_explanations.length === v.options.length ? v.option_explanations : v.options.map(() => null),
      imageUrls: [],
      status: v.status,
      authorId,
      reviewerId: v.reviewer_id,
      version: v.version,
      history: [],
    };
  }

  private inputToQuestion(input: QuestionInput, authorId: string): Question {
    return {
      id: randomUUID(),
      examIds: input.examCodes,
      subject: input.subject,
      topicId: input.topicId,
      prerequisiteSkillIds: input.skillTopicIds ?? [],
      difficulty: input.difficulty,
      difficultySource: "reviewer_estimate",
      source: input.source,
      stem: input.stem,
      options: input.options,
      correctOption: input.correctIndex,
      workedSolution: input.workedSolution ?? "",
      optionExplanations: input.optionExplanations?.length === input.options.length ? input.optionExplanations : input.options.map(() => null),
      imageUrls: [],
      status: "draft",
      authorId,
      reviewerId: null,
      version: 1,
      history: [],
    };
  }

  private async assertTopicMatches(topicId: string, subject: string, db: Db) {
    const t = await one<{ subject: string }>(db, "SELECT subject FROM topics WHERE id = $1", [topicId]);
    if (!t) return badRequest("topic_not_found", "That topic is not in the syllabus map.");
    if (t.subject !== subject) return badRequest("topic_subject_mismatch", `That topic belongs to ${t.subject}, not ${subject}.`);
  }

  /** Insert one version row plus its exam and skill links. Used by editor and by import commit. */
  async insertVersion(db: Db, p: { questionId: string; version: number; input: QuestionInput; authorId: string }): Promise<string> {
    const i = p.input;
    const row = await one<{ id: string }>(
      db,
      `INSERT INTO question_versions
         (question_id, version, subject, topic_id, difficulty, source_type, source_year, stem, options, correct_index,
          worked_solution, option_explanations, status, author_id, change_note, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12::jsonb,'draft',$13,$14,$15) RETURNING id`,
      [
        p.questionId,
        p.version,
        i.subject,
        i.topicId,
        i.difficulty,
        i.source.type,
        i.source.type === "past_question" ? i.source.year : null,
        i.stem.trim(),
        JSON.stringify(i.options),
        i.correctIndex,
        i.workedSolution ?? "",
        JSON.stringify(i.optionExplanations?.length === i.options.length ? i.optionExplanations : i.options.map(() => null)),
        p.authorId,
        i.changeNote ?? null,
        this.clock.now(),
      ],
    );
    const id = row!.id;
    await db.query("INSERT INTO question_exams (question_version_id, exam_id) SELECT $1, id FROM exams WHERE code = ANY($2::text[])", [id, i.examCodes]);
    for (const skill of new Set(i.skillTopicIds ?? [])) await db.query("INSERT INTO question_skills (question_version_id, topic_id) VALUES ($1,$2)", [id, skill]);
    return id;
  }

  private async validate(q: Question, forApproval = false, db: Db = this.db) {
    const errors = validateQuestion(q, await this.catalog.configsForValidation(db), { forApproval, now: this.clock.now() });
    if (errors.length) badRequest("question_invalid", "This question needs fixing before it can be saved.", { problems: errors });
  }

  // ----------------------------------------------------------- authoring

  async create(actor: AuthUser, input: QuestionInput) {
    if (!userCan(actor, "content:question:write")) return forbidden();
    await this.validate(this.inputToQuestion(input, actor.id));
    return this.db.tx(async (tx) => {
      await this.assertTopicMatches(input.topicId, input.subject, tx);
      const q = await one<{ id: string }>(tx, "INSERT INTO questions (created_by, created_at) VALUES ($1,$2) RETURNING id", [actor.id, this.clock.now()]);
      const versionId = await this.insertVersion(tx, { questionId: q!.id, version: 1, input, authorId: actor.id });
      return { questionId: q!.id, versionId, version: 1, status: "draft" as const };
    });
  }

  private async newest(questionId: string, db: Db): Promise<VersionRow> {
    const v = await one<VersionRow>(db, "SELECT * FROM question_versions WHERE question_id = $1 ORDER BY version DESC LIMIT 1 FOR UPDATE", [questionId]);
    return v ?? notFound("question_not_found");
  }

  /**
   * Editing never changes what students already saw: an approved question keeps
   * serving while a NEW draft version is prepared. A draft/in-review version is edited in place
   * (and goes back to draft).
   */
  async update(actor: AuthUser, questionId: string, changes: Partial<QuestionInput>) {
    if (!userCan(actor, "content:question:write")) return forbidden();
    return this.db.tx(async (tx) => {
      const cur = await this.newest(questionId, tx);
      if (cur.status === "retired") return conflict("question_retired", "Retired questions cannot be edited. Create a new question instead.");
      const exams = await this.examCodesOf(cur.id, tx);
      const merged: QuestionInput = {
        examCodes: changes.examCodes ?? exams,
        subject: changes.subject ?? cur.subject,
        topicId: changes.topicId ?? cur.topic_id,
        difficulty: (changes.difficulty ?? cur.difficulty) as QuestionInput["difficulty"],
        source: changes.source ?? (cur.source_type === "past_question" ? { type: "past_question", year: cur.source_year ?? 0 } : { type: "original" }),
        stem: changes.stem ?? cur.stem,
        options: changes.options ?? cur.options,
        correctIndex: changes.correctIndex ?? cur.correct_index,
        workedSolution: changes.workedSolution ?? cur.worked_solution,
        optionExplanations: changes.optionExplanations ?? cur.option_explanations,
        skillTopicIds: changes.skillTopicIds,
        changeNote: changes.changeNote ?? "edited",
      };
      await this.validate(this.inputToQuestion(merged, cur.author_id), false, tx);
      await this.assertTopicMatches(merged.topicId, merged.subject, tx);

      if (cur.status === "approved") {
        const versionId = await this.insertVersion(tx, { questionId, version: cur.version + 1, input: merged, authorId: actor.id });
        return { questionId, versionId, version: cur.version + 1, status: "draft" as const, servingVersion: cur.version };
      }
      await tx.query(
        `UPDATE question_versions SET subject=$2, topic_id=$3, difficulty=$4, source_type=$5, source_year=$6, stem=$7, options=$8::jsonb,
           correct_index=$9, worked_solution=$10, option_explanations=$11::jsonb, status='draft', reviewer_id=NULL, reviewed_at=NULL, change_note=$12
         WHERE id = $1`,
        [
          cur.id,
          merged.subject,
          merged.topicId,
          merged.difficulty,
          merged.source.type,
          merged.source.type === "past_question" ? merged.source.year : null,
          merged.stem.trim(),
          JSON.stringify(merged.options),
          merged.correctIndex,
          merged.workedSolution ?? "",
          JSON.stringify(merged.optionExplanations?.length === merged.options.length ? merged.optionExplanations : merged.options.map(() => null)),
          merged.changeNote,
        ],
      );
      await tx.query("DELETE FROM question_exams WHERE question_version_id = $1", [cur.id]);
      await tx.query("INSERT INTO question_exams (question_version_id, exam_id) SELECT $1, id FROM exams WHERE code = ANY($2::text[])", [cur.id, merged.examCodes]);
      return { questionId, versionId: cur.id, version: cur.version, status: "draft" as const };
    });
  }

  // ----------------------------------------------------------- review workflow

  async submitForReview(actor: AuthUser, questionId: string) {
    if (!userCan(actor, "content:question:write")) return forbidden();
    return this.db.tx(async (tx) => {
      const cur = await this.newest(questionId, tx);
      if (cur.status !== "draft") return conflict("not_a_draft", `A ${cur.status} question cannot be submitted.`);
      await this.validate(this.toQuestion(cur, await this.examCodesOf(cur.id, tx)), false, tx);
      await tx.query("UPDATE question_versions SET status = 'in_review' WHERE id = $1", [cur.id]);
      return { status: "in_review" as const };
    });
  }

  async sendBack(actor: AuthUser, questionId: string, note: string) {
    if (!userCan(actor, "content:question:review")) return forbidden();
    return this.db.tx(async (tx) => {
      const cur = await this.newest(questionId, tx);
      if (cur.status !== "in_review") return conflict("not_in_review");
      await tx.query("UPDATE question_versions SET status = 'draft', reviewer_id = NULL, reviewed_at = NULL, change_note = $2 WHERE id = $1", [cur.id, note]);
      return { status: "draft" as const };
    });
  }

  /** Approve: a DIFFERENT person from the author, with a complete worked solution and an explanation for every wrong option. */
  async approve(actor: AuthUser, questionId: string, ip?: string) {
    if (!userCan(actor, "content:question:approve")) return forbidden();
    return this.db.tx(async (tx) => {
      const cur = await this.newest(questionId, tx);
      if (cur.status !== "in_review") return conflict("not_in_review", "Only questions that were submitted for review can be approved.");
      if (cur.author_id === actor.id) return forbidden("You cannot approve a question you wrote. Ask another reviewer.");
      await this.validate(this.toQuestion(cur, await this.examCodesOf(cur.id, tx)), true, tx);
      const previous = await one<{ id: string; version: number }>(tx, "SELECT id, version FROM question_versions WHERE question_id = $1 AND status = 'approved'", [questionId]);
      if (previous) await tx.query("UPDATE question_versions SET status = 'retired', retired_reason = 'superseded' WHERE id = $1", [previous.id]);
      await tx.query("UPDATE question_versions SET status = 'approved', reviewer_id = $2, reviewed_at = $3 WHERE id = $1", [cur.id, actor.id, this.clock.now()]);
      await this.audit.record(actor, "content:question:approve", { type: "question", id: questionId }, { before: { version: previous?.version ?? null }, after: { version: cur.version } }, ip, tx);
      return { status: "approved" as const, version: cur.version, supersededVersion: previous?.version ?? null };
    });
  }

  async retire(actor: AuthUser, questionId: string, reason: string, ip?: string) {
    if (!userCan(actor, "content:question:retire")) return forbidden();
    return this.db.tx(async (tx) => {
      const cur = await one<VersionRow>(tx, "SELECT * FROM question_versions WHERE question_id = $1 AND status = 'approved' FOR UPDATE", [questionId]);
      if (!cur) return conflict("not_approved", "Only an approved question can be retired.");
      await tx.query("UPDATE question_versions SET status = 'retired', retired_reason = 'withdrawn', change_note = $2 WHERE id = $1", [cur.id, reason]);
      await this.audit.record(actor, "content:question:retire", { type: "question", id: questionId }, { after: { reason, version: cur.version } }, ip, tx);
      return { status: "retired" as const };
    });
  }

  // ----------------------------------------------------------- reading

  async get(actor: AuthUser, questionId: string) {
    if (!userCan(actor, "content:question:write") && !userCan(actor, "content:question:review")) return forbidden();
    const versions = await all<VersionRow>(this.db, "SELECT * FROM question_versions WHERE question_id = $1 ORDER BY version DESC", [questionId]);
    if (versions.length === 0) return notFound("question_not_found");
    const out = [];
    for (const v of versions) out.push({ ...v, exams: await this.examCodesOf(v.id) });
    return { questionId, versions: out };
  }

  async list(actor: AuthUser, f: { status?: string; subject?: string; topicId?: string; q?: string; limit?: number; offset?: number }) {
    if (!userCan(actor, "content:question:write") && !userCan(actor, "content:question:review")) return forbidden();
    const where: string[] = [
      // list the newest version of every question
      "qv.version = (SELECT max(version) FROM question_versions x WHERE x.question_id = qv.question_id)",
    ];
    const p: unknown[] = [];
    const add = (sql: string, v: unknown) => {
      p.push(v);
      where.push(sql.replace("?", `$${p.length}`));
    };
    if (f.status) add("qv.status = ?", f.status);
    if (f.subject) add("qv.subject = ?", f.subject);
    if (f.topicId) add("qv.topic_id = ?", f.topicId);
    if (f.q) add("qv.stem ILIKE ?", "%" + f.q.replace(/[%_\\]/g, "\\$&") + "%");
    p.push(Math.min(f.limit ?? 50, 200), f.offset ?? 0);
    const rows = await all<{ question_id: string; version: number; status: string; subject: string; topic_id: string; difficulty: number; stem: string; author_id: string; created_at: Date }>(
      this.db,
      `SELECT qv.question_id, qv.version, qv.status, qv.subject, qv.topic_id, qv.difficulty, left(qv.stem, 160) AS stem, qv.author_id, qv.created_at
       FROM question_versions qv WHERE ${where.join(" AND ")} ORDER BY qv.created_at DESC LIMIT $${p.length - 1} OFFSET $${p.length}`,
      p,
    );
    return rows.map((r) => ({ questionId: r.question_id, version: r.version, status: r.status, subject: r.subject, topicId: r.topic_id, difficulty: r.difficulty, stemPreview: r.stem, authorId: r.author_id, createdAt: r.created_at }));
  }
}
