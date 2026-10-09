import { PGlite } from "@electric-sql/pglite";
import { ExamConfig, Question, SEED_EXAMS, isServable, validateExamConfig, validateQuestion } from "@a1/core";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { loadMigrations, migrate } from "../src/db/migrate";
import { SEED_NOTE, SEED_QUESTIONS, SEED_TOPICS, seed } from "../src/db/seed";

let db: PGlite;

beforeAll(async () => {
  db = new PGlite();
  await migrate(db, loadMigrations(join(__dirname, "..", "migrations")));
  await seed(db);
}, 60_000);

describe("seed data", () => {
  it("is idempotent", async () => {
    const before = await seed(db);
    const again = await seed(db);
    expect(again).toEqual(before);
    expect(before).toMatchObject({ exams: 4, editions: 4, questions: SEED_QUESTIONS.length });
  });

  it("loads all four exams as configuration, each still draft because CONFIRM items are open", async () => {
    const rows = (await db.query<{ code: string; active: boolean; status: string; config: ExamConfig }>(
      "SELECT e.code, ed.active, ed.status, ed.config FROM exam_editions ed JOIN exams e ON e.id = ed.exam_id ORDER BY e.code",
    )).rows;
    expect(rows.map((r) => r.code)).toEqual(["NECO", "POST_UTME", "UTME", "WASSCE"]);
    expect(rows.filter((r) => r.active).map((r) => r.code)).toEqual(["UTME", "WASSCE"]); // R1 scope
    for (const r of rows) {
      expect(r.status).toBe("draft");
      expect(r.config.confirm.length).toBeGreaterThan(0);
    }
  });

  it("stored exam configs round-trip and still validate", async () => {
    const rows = (await db.query<{ code: string; config: Record<string, unknown> }>("SELECT e.code, ed.config FROM exam_editions ed JOIN exams e ON e.id = ed.exam_id")).rows;
    for (const r of rows) {
      const original = SEED_EXAMS.find((e) => e.id === r.code)!;
      const restored = { ...original, ...r.config } as ExamConfig;
      expect(validateExamConfig(restored), r.code).toEqual([]);
      expect(r.config.diagnosticFraction).toBe(0.25);
    }
  });

  it("covers the subjects of every exam and flags LaTeX subjects", async () => {
    const subjects = (await db.query<{ code: string; uses_latex: boolean }>("SELECT code, uses_latex FROM subjects")).rows;
    const codes = new Set(subjects.map((s) => s.code));
    for (const e of SEED_EXAMS) for (const s of e.subjects) expect(codes.has(s.code)).toBe(true);
    expect(subjects.find((s) => s.code === "mathematics")!.uses_latex).toBe(true);
    expect(subjects.find((s) => s.code === "english")!.uses_latex).toBe(false);
  });

  it("builds a versioned topic map per exam year with hierarchy and prerequisites", async () => {
    const perVersion = (await db.query<{ code: string; n: string }>(
      "SELECT e.code, count(*)::text AS n FROM topics t JOIN syllabus_versions sv ON sv.id = t.syllabus_version_id JOIN exams e ON e.id = sv.exam_id GROUP BY e.code ORDER BY e.code",
    )).rows;
    expect(perVersion).toEqual([{ code: "UTME", n: String(SEED_TOPICS.length) }, { code: "WASSCE", n: String(SEED_TOPICS.length) }]);
    const child = (await db.query<{ parent: string }>(
      "SELECT p.code AS parent FROM topics c JOIN topics p ON p.id = c.parent_id JOIN syllabus_versions sv ON sv.id = c.syllabus_version_id JOIN exams e ON e.id = sv.exam_id WHERE c.code = 'math.quadratics' AND e.code = 'UTME'",
    )).rows;
    expect(child).toEqual([{ parent: "math.algebra" }]);
    expect((await db.query("SELECT 1 FROM topic_prerequisites")).rows.length).toBeGreaterThan(0);
  });

  it("seeds privacy, terms and results-sharing policy versions", async () => {
    const kinds = (await db.query<{ kind: string }>("SELECT kind FROM policy_versions ORDER BY kind")).rows.map((r) => r.kind);
    expect(kinds).toEqual(["privacy", "results_sharing", "terms"]);
  });

  it("creates staff accounts with roles and no password", async () => {
    const rows = (await db.query<{ role: string; password_hash: string | null }>(
      "SELECT r.role, u.password_hash FROM user_roles r JOIN users u ON u.id = r.user_id ORDER BY r.role",
    )).rows;
    expect(rows).toEqual([{ role: "content_reviewer", password_hash: null }, { role: "platform_admin", password_hash: null }]);
  });
});

describe("sample questions", () => {
  async function loadQuestions(): Promise<Question[]> {
    const rows = (await db.query<{
      id: string; subject: string; topic_code: string; difficulty: number; stem: string; options: string[]; correct_index: number;
      worked_solution: string; option_explanations: (string | null)[]; status: string; author_id: string; reviewer_id: string | null; exams: string[];
    }>(
      `SELECT qv.id, qv.subject, t.code AS topic_code, qv.difficulty, qv.stem, qv.options, qv.correct_index, qv.worked_solution,
              qv.option_explanations, qv.status, qv.author_id, qv.reviewer_id,
              array_agg(e.code) AS exams
       FROM question_versions qv
       JOIN topics t ON t.id = qv.topic_id
       JOIN question_exams qe ON qe.question_version_id = qv.id
       JOIN exams e ON e.id = qe.exam_id
       GROUP BY qv.id, t.code`,
    )).rows;
    return rows.map((r) => ({
      id: r.id,
      examIds: r.exams as Question["examIds"],
      subject: r.subject,
      topicId: r.topic_code,
      prerequisiteSkillIds: [],
      difficulty: r.difficulty as Question["difficulty"],
      difficultySource: "reviewer_estimate",
      source: { type: "original" },
      stem: r.stem,
      options: r.options,
      correctOption: r.correct_index,
      workedSolution: r.worked_solution,
      optionExplanations: r.option_explanations,
      imageUrls: [],
      status: r.status as Question["status"],
      authorId: r.author_id,
      reviewerId: r.reviewer_id,
      version: 1,
      history: [],
    }));
  }

  it("has English and Mathematics for UTME and WASSCE", async () => {
    const qs = await loadQuestions();
    expect(qs.length).toBe(SEED_QUESTIONS.length);
    expect(new Set(qs.map((q) => q.subject))).toEqual(new Set(["english", "mathematics"]));
    for (const q of qs) expect([...q.examIds].sort()).toEqual(["UTME", "WASSCE"]);
  });

  it("every sample passes the full approval validation from @a1/core (options per exam config, explanations, LaTeX)", async () => {
    for (const q of await loadQuestions()) {
      expect(validateQuestion(q, SEED_EXAMS, { forApproval: true }), q.stem).toEqual([]);
    }
  });

  it("are approved by a different person than their author, and servable", async () => {
    for (const q of await loadQuestions()) {
      expect(q.status).toBe("approved");
      expect(q.reviewerId).not.toBeNull();
      expect(q.reviewerId).not.toBe(q.authorId);
      expect(isServable(q)).toBe(true);
    }
  });

  it("have a unique stem, exactly one correct answer and distinct options", () => {
    expect(new Set(SEED_QUESTIONS.map((q) => q.stem)).size).toBe(SEED_QUESTIONS.length);
    for (const q of SEED_QUESTIONS) {
      expect(new Set(q.options).size).toBe(4);
      expect(q.explanations.filter((e) => e === null)).toHaveLength(1);
      expect(q.explanations[q.correct]).toBeNull();
    }
  });

  it("have a difficulty spread and every topic used exists in the map", () => {
    expect(new Set(SEED_QUESTIONS.map((q) => q.difficulty)).size).toBeGreaterThanOrEqual(3);
    const known = new Set(SEED_TOPICS.map((t) => t.code));
    for (const q of SEED_QUESTIONS) expect(known.has(q.topic), q.topic).toBe(true);
  });

  it("are clearly marked as samples", async () => {
    const notes = (await db.query<{ change_note: string }>("SELECT DISTINCT change_note FROM question_versions")).rows;
    expect(notes).toEqual([{ change_note: SEED_NOTE }]);
  });
});
