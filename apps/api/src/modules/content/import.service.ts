import { Inject, Injectable } from "@nestjs/common";
import {
  ExamId,
  ImportFormat,
  PreviewRow,
  buildPreview,
  detectTextFormat,
  importSummary,
  parseCsv,
  parseFormatA,
  parseFormatB,
  parseTabular,
  RawImportedQuestion,
} from "@a1/core";
import { randomUUID } from "node:crypto";
import { DB, Db, all, one } from "../../db/db";
import { AuthUser, userCan } from "../../common/auth";
import { badRequest, conflict, forbidden, notFound } from "../../common/errors";
import { CLOCK, Clock } from "../../common/platform";
import { ExamCatalog } from "../exams/exam-catalog.service";
import { ContentService, QuestionInput } from "./content.service";

export const MAX_IMPORT_BYTES = 2 * 1024 * 1024;
export const MAX_IMPORT_ROWS = 2000;

@Injectable()
export class ImportService {
  constructor(
    @Inject(DB) private db: Db,
    @Inject(CLOCK) private clock: Clock,
    @Inject(ExamCatalog) private catalog: ExamCatalog,
    @Inject(ContentService) private content: ContentService,
  ) {}

  private parse(format: ImportFormat | "auto", text: string): { format: ImportFormat; items: RawImportedQuestion[] } {
    let fmt: ImportFormat;
    if (format === "auto") {
      const detected = detectTextFormat(text);
      if (detected) fmt = detected;
      else if (text.includes(",") && /\bstem\b/i.test(text.split(/\r?\n/, 1)[0] ?? "")) fmt = "csv";
      else return badRequest("format_unknown", "We could not tell which format this file is in. Pick one explicitly.");
    } else fmt = format;

    if (fmt === "readefined_a") return { format: fmt, items: parseFormatA(text) };
    if (fmt === "readefined_b") return { format: fmt, items: parseFormatB(text) };
    const { items, headerErrors } = parseTabular(parseCsv(text));
    if (headerErrors.length) return badRequest("csv_header_invalid", headerErrors.join(" "), { problems: headerErrors });
    return { format: fmt, items };
  }

  /** Load the topic map the import resolves against (the syllabus of the first selected exam). */
  private async topicResolver(examCode: ExamId) {
    const topics = await all<{ id: string; code: string; name: string; subject: string }>(
      this.db,
      `SELECT t.id, t.code, t.name, t.subject FROM topics t
       JOIN syllabus_versions sv ON sv.id = t.syllabus_version_id JOIN exams e ON e.id = sv.exam_id
       WHERE e.code = $1 AND sv.year = (SELECT max(year) FROM syllabus_versions s2 WHERE s2.exam_id = e.id)`,
      [examCode],
    );
    const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    return (subject: string, ref: { code?: string; text?: string }): string | null => {
      const inSubject = topics.filter((t) => t.subject === subject);
      if (ref.code) {
        const hit = inSubject.find((t) => t.code.toLowerCase() === ref.code!.toLowerCase());
        if (hit) return hit.id;
      }
      if (ref.text) {
        const want = norm(ref.text);
        const exact = inSubject.find((t) => norm(t.name) === want || norm(t.code) === want);
        if (exact) return exact.id;
        // "Concord" should find "Concord (subject-verb agreement)", but only when that is unambiguous
        const near = inSubject.filter((t) => norm(t.name).startsWith(want + " ") || want.startsWith(norm(t.name) + " "));
        if (near.length === 1) return near[0]!.id;
      }
      return null;
    };
  }

  /** Step 1: parse and validate; nothing becomes a question yet. */
  async preview(actor: AuthUser, input: { format: ImportFormat | "auto"; content: string; defaultExams: ExamId[] }) {
    if (!userCan(actor, "content:question:write")) return forbidden();
    if (Buffer.byteLength(input.content, "utf8") > MAX_IMPORT_BYTES) return badRequest("file_too_large", "That file is too large. Split it into smaller files.");
    if (input.defaultExams.length === 0) return badRequest("exam_required", "Choose which exam(s) these questions are for.");
    const { format, items } = this.parse(input.format, input.content);
    if (items.length === 0) return badRequest("nothing_found", "No questions were found in that file.");
    if (items.length > MAX_IMPORT_ROWS) return badRequest("too_many_rows", `Please import at most ${MAX_IMPORT_ROWS} questions at a time.`);

    const rows = buildPreview(items, {
      exams: await this.catalog.configsForValidation(),
      defaultExamIds: input.defaultExams,
      authorId: actor.id,
      now: this.clock.now(),
      newId: randomUUID,
      resolveTopic: await this.topicResolver(input.defaultExams[0]!),
    });
    const summary = importSummary(rows);

    const batchId = await this.db.tx(async (tx) => {
      const b = await one<{ id: string }>(tx, "INSERT INTO import_batches (uploaded_by, format, total_rows, valid_rows, created_at) VALUES ($1,$2,$3,$4,$5) RETURNING id", [
        actor.id,
        format,
        summary.total,
        summary.valid,
        this.clock.now(),
      ]);
      for (const r of rows) {
        await tx.query("INSERT INTO import_rows (batch_id, row_no, raw, parsed, errors, warnings) VALUES ($1,$2,$3,$4::jsonb,$5::jsonb,$6::jsonb)", [
          b!.id,
          r.rowNo,
          items.find((i) => i.rowNo === r.rowNo)?.stem.slice(0, 300) ?? null,
          r.question ? JSON.stringify(this.toInput(r)) : null,
          JSON.stringify(r.errors),
          JSON.stringify(r.warnings),
        ]);
      }
      return b!.id;
    });
    return { batchId, format, summary, rows: rows.slice(0, 300).map((r) => ({ rowNo: r.rowNo, valid: r.valid, errors: r.errors, warnings: r.warnings, stem: r.question?.stem.slice(0, 120) })) };
  }

  private toInput(r: PreviewRow): QuestionInput {
    const q = r.question!;
    return {
      examCodes: q.examIds,
      subject: q.subject,
      topicId: q.topicId,
      difficulty: q.difficulty,
      source: q.source.type === "past_question" ? { type: "past_question", year: q.source.year } : { type: "original" },
      stem: q.stem,
      options: q.options,
      correctIndex: q.correctOption,
      workedSolution: q.workedSolution,
      optionExplanations: q.optionExplanations,
      changeNote: q.history[0]?.note,
    };
  }

  /** Step 2: valid rows become DRAFT questions (never approved), all or nothing. */
  async commit(actor: AuthUser, batchId: string) {
    if (!userCan(actor, "content:question:write")) return forbidden();
    return this.db.tx(async (tx) => {
      const batch = await one<{ id: string; uploaded_by: string; status: string }>(tx, "SELECT id, uploaded_by, status FROM import_batches WHERE id = $1 FOR UPDATE", [batchId]);
      if (!batch) return notFound("batch_not_found");
      if (batch.uploaded_by !== actor.id) return forbidden("Only the person who uploaded this file can commit it.");
      if (batch.status !== "previewed") return conflict("already_" + batch.status, "This import was already finished.");
      const rows = await all<{ id: string; parsed: QuestionInput }>(tx, "SELECT id, parsed FROM import_rows WHERE batch_id = $1 AND parsed IS NOT NULL AND jsonb_array_length(errors) = 0 ORDER BY row_no", [batchId]);
      let created = 0;
      for (const r of rows) {
        const q = await one<{ id: string }>(tx, "INSERT INTO questions (created_by, created_at) VALUES ($1,$2) RETURNING id", [actor.id, this.clock.now()]);
        const versionId = await this.content.insertVersion(tx, { questionId: q!.id, version: 1, input: r.parsed, authorId: actor.id });
        await tx.query("UPDATE import_rows SET question_version_id = $2 WHERE id = $1", [r.id, versionId]);
        created++;
      }
      await tx.query("UPDATE import_batches SET status = 'committed', committed_at = $2 WHERE id = $1", [batchId, this.clock.now()]);
      const total = Number((await one<{ n: string }>(tx, "SELECT count(*)::text AS n FROM import_rows WHERE batch_id = $1", [batchId]))!.n);
      return { created, skippedInvalid: total - created };
    });
  }

  async discard(actor: AuthUser, batchId: string) {
    if (!userCan(actor, "content:question:write")) return forbidden();
    const r = await this.db.query("UPDATE import_batches SET status = 'discarded' WHERE id = $1 AND uploaded_by = $2 AND status = 'previewed' RETURNING id", [batchId, actor.id]);
    if (r.rows.length === 0) return notFound("batch_not_found");
    return { ok: true };
  }
}
