import { Inject, Injectable } from "@nestjs/common";
import { ExamConfig, ExamId, validateExamConfig } from "@a1/core";
import { DB, Db, all, one } from "../../db/db";
import { AuthUser, userCan } from "../../common/auth";
import { AuditService } from "../../common/audit.service";
import { badRequest, conflict, forbidden, notFound } from "../../common/errors";
import { ExamCatalog } from "../exams/exam-catalog.service";

export interface TopicRow {
  id: string;
  subject: string;
  parent_id: string | null;
  code: string;
  name: string;
  sort_order: number;
  weight: string | null;
}

/** Syllabus/topic-map editor and exam-configuration editor (R1.13). Every change is audited. */
@Injectable()
export class AdminConfigService {
  constructor(@Inject(DB) private db: Db, @Inject(AuditService) private audit: AuditService, @Inject(ExamCatalog) private catalog: ExamCatalog) {}

  // ------------------------------------------------------------ topic map

  private async syllabusId(examCode: ExamId, db: Db = this.db): Promise<string> {
    const r = await one<{ id: string }>(
      db,
      "SELECT sv.id FROM syllabus_versions sv JOIN exams e ON e.id = sv.exam_id WHERE e.code = $1 ORDER BY sv.year DESC LIMIT 1",
      [examCode],
    );
    return r?.id ?? notFound("syllabus_not_found");
  }

  async listTopics(actor: AuthUser, examCode: ExamId) {
    if (!userCan(actor, "content:syllabus:write") && !userCan(actor, "content:question:write")) return forbidden();
    const id = await this.syllabusId(examCode);
    const topics = await all<TopicRow>(this.db, "SELECT id, subject, parent_id, code, name, sort_order, weight FROM topics WHERE syllabus_version_id = $1 ORDER BY subject, sort_order, name", [id]);
    const prereq = await all<{ topic_id: string; prerequisite_topic_id: string }>(
      this.db,
      "SELECT tp.topic_id, tp.prerequisite_topic_id FROM topic_prerequisites tp JOIN topics t ON t.id = tp.topic_id WHERE t.syllabus_version_id = $1",
      [id],
    );
    return {
      syllabusVersionId: id,
      topics: topics.map((t) => ({
        id: t.id,
        subject: t.subject,
        parentId: t.parent_id,
        code: t.code,
        name: t.name,
        sortOrder: t.sort_order,
        weight: t.weight === null ? null : Number(t.weight),
        prerequisites: prereq.filter((p) => p.topic_id === t.id).map((p) => p.prerequisite_topic_id),
      })),
    };
  }

  async createTopic(actor: AuthUser, examCode: ExamId, input: { subject: string; code: string; name: string; parentId?: string | null; weight?: number | null; sortOrder?: number }, ip?: string) {
    if (!userCan(actor, "content:syllabus:write")) return forbidden();
    return this.db.tx(async (tx) => {
      const sv = await this.syllabusId(examCode, tx);
      const subject = await one(tx, "SELECT 1 FROM subjects WHERE code = $1", [input.subject]);
      if (!subject) return badRequest("subject_unknown");
      if (input.parentId) {
        const p = await one<{ subject: string }>(tx, "SELECT subject FROM topics WHERE id = $1 AND syllabus_version_id = $2", [input.parentId, sv]);
        if (!p || p.subject !== input.subject) return badRequest("parent_invalid", "The parent topic must be in the same subject and syllabus.");
      }
      const dup = await one(tx, "SELECT 1 FROM topics WHERE syllabus_version_id = $1 AND code = $2", [sv, input.code]);
      if (dup) return conflict("topic_code_taken", "That topic code is already used.");
      const t = await one<{ id: string }>(
        tx,
        "INSERT INTO topics (syllabus_version_id, subject, parent_id, code, name, sort_order, weight) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id",
        [sv, input.subject, input.parentId ?? null, input.code.trim(), input.name.trim(), input.sortOrder ?? 0, input.weight ?? null],
      );
      await this.audit.record(actor, "content:syllabus:write", { type: "topic", id: t!.id }, { after: { examCode, ...input } }, ip, tx);
      return { id: t!.id };
    });
  }

  async updateTopic(actor: AuthUser, topicId: string, changes: { name?: string; weight?: number | null; sortOrder?: number; parentId?: string | null }, ip?: string) {
    if (!userCan(actor, "content:syllabus:write")) return forbidden();
    return this.db.tx(async (tx) => {
      const cur = await one<TopicRow & { syllabus_version_id: string }>(tx, "SELECT * FROM topics WHERE id = $1 FOR UPDATE", [topicId]);
      if (!cur) return notFound("topic_not_found");
      if (changes.parentId) {
        if (changes.parentId === topicId) return badRequest("parent_invalid", "A topic cannot be its own parent.");
        // refuse cycles: walk up from the proposed parent
        let walk: string | null = changes.parentId;
        for (let i = 0; walk && i < 20; i++) {
          if (walk === topicId) return badRequest("parent_cycle", "That would make the topic its own ancestor.");
          const row: { parent_id: string | null } | undefined = await one(tx, "SELECT parent_id FROM topics WHERE id = $1", [walk]);
          walk = row?.parent_id ?? null;
        }
      }
      await tx.query(
        `UPDATE topics SET name = COALESCE($2, name), weight = CASE WHEN $3::boolean THEN $4 ELSE weight END,
           sort_order = COALESCE($5, sort_order), parent_id = CASE WHEN $6::boolean THEN $7 ELSE parent_id END WHERE id = $1`,
        [topicId, changes.name?.trim() ?? null, changes.weight !== undefined, changes.weight ?? null, changes.sortOrder ?? null, changes.parentId !== undefined, changes.parentId ?? null],
      );
      await this.audit.record(actor, "content:syllabus:write", { type: "topic", id: topicId }, { before: { name: cur.name, weight: cur.weight, parentId: cur.parent_id }, after: changes }, ip, tx);
      return { ok: true };
    });
  }

  /** Replace a topic's prerequisite list. Cycles are refused, so "start from the basics" paths always end. */
  async setPrerequisites(actor: AuthUser, topicId: string, prerequisiteIds: string[], ip?: string) {
    if (!userCan(actor, "content:syllabus:write")) return forbidden();
    return this.db.tx(async (tx) => {
      const topic = await one<{ syllabus_version_id: string }>(tx, "SELECT syllabus_version_id FROM topics WHERE id = $1", [topicId]);
      if (!topic) return notFound("topic_not_found");
      const ids = [...new Set(prerequisiteIds)];
      if (ids.includes(topicId)) return badRequest("prerequisite_cycle", "A topic cannot require itself.");
      const found = await all<{ id: string }>(tx, "SELECT id FROM topics WHERE id = ANY($1::uuid[]) AND syllabus_version_id = $2", [ids, topic.syllabus_version_id]);
      if (found.length !== ids.length) return badRequest("prerequisite_invalid", "Prerequisites must be topics in the same syllabus.");

      // graph of all prerequisite edges except this topic's current ones, plus the proposed ones
      const edges = await all<{ topic_id: string; prerequisite_topic_id: string }>(
        tx,
        "SELECT tp.topic_id, tp.prerequisite_topic_id FROM topic_prerequisites tp JOIN topics t ON t.id = tp.topic_id WHERE t.syllabus_version_id = $1 AND tp.topic_id <> $2",
        [topic.syllabus_version_id, topicId],
      );
      const next = new Map<string, string[]>();
      for (const e of edges) next.set(e.topic_id, [...(next.get(e.topic_id) ?? []), e.prerequisite_topic_id]);
      next.set(topicId, ids);
      const stack = [...ids];
      const seen = new Set<string>();
      while (stack.length) {
        const n = stack.pop()!;
        if (n === topicId) return badRequest("prerequisite_cycle", "Those prerequisites would loop back to this topic.");
        if (seen.has(n)) continue;
        seen.add(n);
        stack.push(...(next.get(n) ?? []));
      }
      await tx.query("DELETE FROM topic_prerequisites WHERE topic_id = $1", [topicId]);
      for (const id of ids) await tx.query("INSERT INTO topic_prerequisites (topic_id, prerequisite_topic_id) VALUES ($1,$2)", [topicId, id]);
      await this.audit.record(actor, "content:syllabus:write", { type: "topic_prerequisites", id: topicId }, { after: { prerequisiteIds: ids } }, ip, tx);
      return { ok: true };
    });
  }

  // ------------------------------------------------------------ exam editions

  async listEditions(actor: AuthUser) {
    if (!userCan(actor, "admin:exams:configure")) return forbidden();
    const rows = await all<{ id: string; code: string; year: number; active: boolean; status: string; config: Record<string, unknown> }>(
      this.db,
      "SELECT ed.id, e.code, ed.year, ed.active, ed.status, ed.config FROM exam_editions ed JOIN exams e ON e.id = ed.exam_id ORDER BY e.code, ed.year DESC",
    );
    return rows.map((r) => ({ editionId: r.id, exam: r.code, year: r.year, active: r.active, status: r.status, config: r.config, openConfirmItems: ((r.config.confirm as string[]) ?? []).length }));
  }

  /** Replace parts of an edition's config (timings, questions per subject, grade bands...). Re-validated as a whole. */
  async updateConfig(actor: AuthUser, editionId: string, patch: Partial<Omit<ExamConfig, "id" | "year" | "name" | "active">>, ip?: string) {
    if (!userCan(actor, "admin:exams:configure")) return forbidden();
    return this.db.tx(async (tx) => {
      const cur = await one<{ config: Record<string, unknown>; status: string; code: ExamId; year: number; name: string; active: boolean }>(
        tx,
        "SELECT ed.config, ed.status, e.code, ed.year, e.name, ed.active FROM exam_editions ed JOIN exams e ON e.id = ed.exam_id WHERE ed.id = $1 FOR UPDATE",
        [editionId],
      );
      if (!cur) return notFound("edition_not_found");
      if (cur.status === "live") return conflict("edition_live", "A live exam cannot be edited. Move it back to draft first.");
      const merged = { ...cur.config, ...patch };
      const problems = validateExamConfig({ ...(merged as unknown as ExamConfig), id: cur.code, year: cur.year, name: cur.name, active: cur.active });
      if (problems.length) return badRequest("config_invalid", "That configuration has problems.", { problems });
      await tx.query("UPDATE exam_editions SET config = $2::jsonb, status = 'draft', updated_at = now() WHERE id = $1", [editionId, JSON.stringify(merged)]);
      await this.audit.record(actor, "admin:exams:configure", { type: "exam_edition", id: editionId }, { before: cur.config, after: merged }, ip, tx);
      return { ok: true, status: "draft" };
    });
  }

  /** Someone has verified a CONFIRM item with JAMB/WAEC: record it and remove it from the open list. */
  async resolveConfirmItem(actor: AuthUser, editionId: string, item: string, evidence: string, ip?: string) {
    if (!userCan(actor, "admin:exams:configure")) return forbidden();
    return this.db.tx(async (tx) => {
      const cur = await one<{ config: { confirm?: string[] } & Record<string, unknown>; status: string }>(tx, "SELECT config, status FROM exam_editions WHERE id = $1 FOR UPDATE", [editionId]);
      if (!cur) return notFound("edition_not_found");
      const open = cur.config.confirm ?? [];
      if (!open.includes(item)) return notFound("confirm_item_not_found");
      const config = { ...cur.config, confirm: open.filter((x) => x !== item) };
      await tx.query("UPDATE exam_editions SET config = $2::jsonb, updated_at = now() WHERE id = $1", [editionId, JSON.stringify(config)]);
      await this.audit.record(actor, "admin:exams:configure", { type: "exam_edition", id: editionId }, { before: { confirm: open }, after: { resolved: item, evidence, remaining: config.confirm.length } }, ip, tx);
      return { remaining: config.confirm.length };
    });
  }

  /** draft -> confirmed -> live. Both need every CONFIRM item resolved and a valid configuration. */
  async setStatus(actor: AuthUser, editionId: string, status: "draft" | "confirmed" | "live", active: boolean | undefined, ip?: string) {
    if (!userCan(actor, "admin:exams:configure")) return forbidden();
    return this.db.tx(async (tx) => {
      const cur = await one<{ config: Record<string, unknown>; status: string; code: ExamId; year: number; name: string; active: boolean }>(
        tx,
        "SELECT ed.config, ed.status, e.code, ed.year, e.name, ed.active FROM exam_editions ed JOIN exams e ON e.id = ed.exam_id WHERE ed.id = $1 FOR UPDATE",
        [editionId],
      );
      if (!cur) return notFound("edition_not_found");
      if (status !== "draft") {
        const open = (cur.config.confirm as string[] | undefined) ?? [];
        if (open.length) return conflict("confirm_items_open", "Resolve every CONFIRM item with JAMB/WAEC before confirming this exam.", { open });
        const problems = validateExamConfig({ ...(cur.config as unknown as ExamConfig), id: cur.code, year: cur.year, name: cur.name, active: cur.active });
        if (problems.length) return badRequest("config_invalid", "That configuration has problems.", { problems });
      }
      await tx.query("UPDATE exam_editions SET status = $2, active = COALESCE($3, active), updated_at = now() WHERE id = $1", [editionId, status, active ?? null]);
      await this.audit.record(actor, "admin:exams:configure", { type: "exam_edition", id: editionId }, { before: { status: cur.status, active: cur.active }, after: { status, active: active ?? cur.active } }, ip, tx);
      return { status, active: active ?? cur.active };
    });
  }
}
