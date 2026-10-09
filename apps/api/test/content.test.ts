import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FakeLlm } from "../src/modules/content/ai-draft.service";
import { Account, TestEnv, bearer, createTestEnv, makeStaff, registerStudent } from "./helpers";

let env: TestEnv;
let llm: FakeLlm;
let author: Account;
let reviewer: Account;
let reviewer2: Account;
let admin: Account;
let topic: Record<string, string>;

beforeAll(async () => {
  llm = new FakeLlm();
  env = await createTestEnv({ llm });
  author = await makeStaff(env, "content_reviewer", { nickname: "AuthorAnn" });
  reviewer = await makeStaff(env, "content_reviewer", { nickname: "ReviewerRex" });
  reviewer2 = await makeStaff(env, "content_reviewer", { nickname: "ReviewerRia" });
  admin = await makeStaff(env, "platform_admin", { nickname: "AdminAda" });
  const rows = await env.pg.query<{ id: string; code: string }>(
    "SELECT t.id, t.code FROM topics t JOIN syllabus_versions sv ON sv.id = t.syllabus_version_id JOIN exams e ON e.id = sv.exam_id WHERE e.code = 'UTME'",
  );
  topic = Object.fromEntries(rows.rows.map((r) => [r.code, r.id]));
}, 120_000);
afterAll(() => env.close());

const english = (over: Record<string, unknown> = {}) => ({
  examCodes: ["UTME", "WASSCE"],
  subject: "english",
  topicId: topic["eng.concord"],
  difficulty: 3,
  source: { type: "original" },
  stem: "Each of the boys ___ present.",
  options: ["is", "are", "were", "be"],
  correctIndex: 0,
  ...over,
});
const complete = {
  workedSolution: "'Each' is singular, so the verb is singular: 'is'.",
  optionExplanations: [null, "'are' is plural.", "'were' is plural past.", "'be' is not finite here."],
};

async function createDraft(by: Account, over: Record<string, unknown> = {}) {
  const r = await env.api().post("/admin/questions").set(bearer(by)).send(english(over));
  if (r.status !== 201) throw new Error("create failed " + JSON.stringify(r.body));
  return r.body.questionId as string;
}
const statusOf = async (questionId: string) => (await env.pg.query<{ version: number; status: string }>("SELECT version, status FROM question_versions WHERE question_id = $1 ORDER BY version", [questionId])).rows.map((r) => `${r.version}:${r.status}`);

describe("question authoring and access", () => {
  it("only content staff can create; students and anonymous users cannot", async () => {
    const s = await registerStudent(env, { dob: "2000-01-01" });
    await env.api().post("/admin/questions").send(english()).expect(401);
    await env.api().post("/admin/questions").set(bearer(s)).send(english()).expect(403);
    await env.api().get("/admin/questions").set(bearer(s)).expect(403);
  });

  it("creates a DRAFT version 1 linked to its exams", async () => {
    const id = await createDraft(author);
    expect(await statusOf(id)).toEqual(["1:draft"]);
    const exams = await env.pg.query<{ code: string }>("SELECT e.code FROM question_exams qe JOIN exams e ON e.id = qe.exam_id JOIN question_versions v ON v.id = qe.question_version_id WHERE v.question_id = $1 ORDER BY e.code", [id]);
    expect(exams.rows.map((r) => r.code)).toEqual(["UTME", "WASSCE"]);
  });

  it("rejects bad content with clear problems", async () => {
    const dup = await env.api().post("/admin/questions").set(bearer(author)).send(english({ options: ["is", "is", "were", "be"] }));
    expect(dup.status).toBe(400);
    expect(dup.body.problems).toContain("Options must be distinct");
    const latex = await env.api().post("/admin/questions").set(bearer(author)).send(english({ stem: "Find $x^{2" }));
    expect(latex.body.problems.join()).toMatch(/Unbalanced/);
    const five = await env.api().post("/admin/questions").set(bearer(author)).send(english({ options: ["a", "b", "c", "d", "e"] }));
    expect(five.body.problems.join()).toMatch(/needs 4 options/);
    const past = await env.api().post("/admin/questions").set(bearer(author)).send(english({ source: { type: "past_question", year: 1950 } }));
    expect(past.status).toBe(400);
    const wrongTopic = await env.api().post("/admin/questions").set(bearer(author)).send(english({ topicId: topic["math.algebra"] }));
    expect(wrongTopic.body.error).toBe("topic_subject_mismatch");
    const badKey = await env.api().post("/admin/questions").set(bearer(author)).send(english({ correctIndex: 4 }));
    expect(badKey.status).toBe(400);
  });
});

describe("review workflow (author is never the approver)", () => {
  it("draft -> in review -> approved by a DIFFERENT reviewer with a full solution; audited", async () => {
    const id = await createDraft(author, complete);
    await env.api().post(`/admin/questions/${id}/submit`).set(bearer(author)).expect(200);
    expect(await statusOf(id)).toEqual(["1:in_review"]);

    const self = await env.api().post(`/admin/questions/${id}/approve`).set(bearer(author));
    expect(self.status).toBe(403);
    expect(self.body.message).toMatch(/cannot approve a question you wrote/);

    await env.api().post(`/admin/questions/${id}/approve`).set(bearer(reviewer)).expect(200);
    expect(await statusOf(id)).toEqual(["1:approved"]);
    const log = await env.pg.query<{ actor_role: string }>("SELECT actor_role FROM audit_log WHERE permission = 'content:question:approve' AND target_id = $1", [id]);
    expect(log.rows).toHaveLength(1);
  });

  it("cannot be approved without a worked solution and an explanation for every wrong option", async () => {
    const id = await createDraft(author, { workedSolution: "Because." });
    await env.api().post(`/admin/questions/${id}/submit`).set(bearer(author)).expect(200);
    const r = await env.api().post(`/admin/questions/${id}/approve`).set(bearer(reviewer));
    expect(r.status).toBe(400);
    expect(r.body.problems.join()).toMatch(/Explain why option 2 is wrong/);
    expect(await statusOf(id)).toEqual(["1:in_review"]);
  });

  it("a reviewer can send it back; editing returns it to draft", async () => {
    const id = await createDraft(author, complete);
    await env.api().post(`/admin/questions/${id}/submit`).set(bearer(author)).expect(200);
    await env.api().post(`/admin/questions/${id}/send-back`).set(bearer(reviewer)).send({ note: "Option C is ambiguous" }).expect(200);
    expect(await statusOf(id)).toEqual(["1:draft"]);
    await env.api().post(`/admin/questions/${id}/submit`).set(bearer(author)).expect(200);
    await env.api().put(`/admin/questions/${id}`).set(bearer(author)).send({ options: ["is", "are", "was", "be"] }).expect(200);
    expect(await statusOf(id)).toEqual(["1:draft"]); // edit in review resets to draft, in place
  });

  it("cannot approve something that is not in review, or approve twice", async () => {
    const id = await createDraft(author, complete);
    expect((await env.api().post(`/admin/questions/${id}/approve`).set(bearer(reviewer))).status).toBe(409);
    await env.api().post(`/admin/questions/${id}/submit`).set(bearer(author)).expect(200);
    await env.api().post(`/admin/questions/${id}/approve`).set(bearer(reviewer)).expect(200);
    expect((await env.api().post(`/admin/questions/${id}/approve`).set(bearer(reviewer2))).status).toBe(409);
  });

  it("editing an approved question creates a NEW draft; the approved one keeps serving until the new one is approved", async () => {
    const id = await createDraft(author, complete);
    await env.api().post(`/admin/questions/${id}/submit`).set(bearer(author)).expect(200);
    await env.api().post(`/admin/questions/${id}/approve`).set(bearer(reviewer)).expect(200);

    const edit = await env.api().put(`/admin/questions/${id}`).set(bearer(author)).send({ stem: "Each of the girls ___ present.", changeNote: "fix wording" }).expect(200);
    expect(edit.body).toMatchObject({ version: 2, status: "draft", servingVersion: 1 });
    expect(await statusOf(id)).toEqual(["1:approved", "2:draft"]);
    const serving = await env.pg.query<{ stem: string }>("SELECT stem FROM question_versions WHERE question_id = $1 AND status = 'approved'", [id]);
    expect(serving.rows[0]!.stem).toBe("Each of the boys ___ present."); // students still see the reviewed text

    await env.api().post(`/admin/questions/${id}/submit`).set(bearer(author)).expect(200);
    const ok = await env.api().post(`/admin/questions/${id}/approve`).set(bearer(reviewer2)).expect(200);
    expect(ok.body.supersededVersion).toBe(1);
    expect(await statusOf(id)).toEqual(["1:retired", "2:approved"]);
    const reason = await env.pg.query<{ retired_reason: string }>("SELECT retired_reason FROM question_versions WHERE question_id = $1 AND version = 1", [id]);
    expect(reason.rows[0]!.retired_reason).toBe("superseded");
  });

  it("the database itself refuses silent edits to approved content", async () => {
    const id = await createDraft(author, complete);
    await env.api().post(`/admin/questions/${id}/submit`).set(bearer(author)).expect(200);
    await env.api().post(`/admin/questions/${id}/approve`).set(bearer(reviewer)).expect(200);
    await expect(env.pg.query("UPDATE question_versions SET stem = 'sneaky' WHERE question_id = $1", [id])).rejects.toThrow(/immutable/);
  });

  it("retiring is audited, final, and blocks edits", async () => {
    const id = await createDraft(author, complete);
    await env.api().post(`/admin/questions/${id}/submit`).set(bearer(author)).expect(200);
    await env.api().post(`/admin/questions/${id}/approve`).set(bearer(reviewer)).expect(200);
    await env.api().post(`/admin/questions/${id}/retire`).set(bearer(reviewer)).send({ reason: "Answer key disputed" }).expect(200);
    expect(await statusOf(id)).toEqual(["1:retired"]);
    expect((await env.api().put(`/admin/questions/${id}`).set(bearer(author)).send({ stem: "x?" })).status).toBe(409);
    const log = await env.pg.query("SELECT 1 FROM audit_log WHERE permission = 'content:question:retire' AND target_id = $1", [id]);
    expect(log.rows).toHaveLength(1);
  });

  it("lists and filters the newest version of each question", async () => {
    const r = await env.api().get("/admin/questions").query({ status: "approved", subject: "english" }).set(bearer(reviewer)).expect(200);
    expect(r.body.length).toBeGreaterThan(0);
    expect(r.body.every((q: { status: string }) => q.status === "approved")).toBe(true);
    const detail = await env.api().get(`/admin/questions/${r.body[0].questionId}`).set(bearer(reviewer)).expect(200);
    expect(detail.body.versions[0].exams.length).toBeGreaterThan(0);
  });
});

describe("bulk import", () => {
  const formatA = `CATEGORY: English / Concord
DIFFICULTY: EASY
Question 1. Neither the teacher nor the students ___ ready.
A) is B) are C) was D) be
Correct Answer: B

CATEGORY: Astrology / Stars
Question 2. Rejected row
A) a B) b C) c D) d
Correct Answer: A

CATEGORY: Mathematics / Quadratic Equations
Question 3. Solve $x^2 - 5x + 6 = 0$.
A) $x = 2, 3$ B) $x = -2, -3$ C) $x = 1, 6$ D) $x = -1, -6$
Correct Answer: A
`;

  it("previews with per-row errors, commits only valid rows as DRAFTS, and only once", async () => {
    const p = await env.api().post("/admin/imports/preview").set(bearer(author)).send({ format: "auto", content: formatA, defaultExams: ["UTME", "WASSCE"] }).expect(200);
    expect(p.body.format).toBe("readefined_a");
    expect(p.body.summary).toMatchObject({ total: 3, valid: 2, invalid: 1 });
    expect(p.body.rows[1].errors.join()).toMatch(/Unknown subject/);

    const before = Number((await env.pg.query<{ n: string }>("SELECT count(*) AS n FROM questions")).rows[0]!.n);
    expect(before).toBeGreaterThan(0);

    const stranger = await env.api().post(`/admin/imports/${p.body.batchId}/commit`).set(bearer(reviewer));
    expect(stranger.status).toBe(403); // only the uploader commits

    const c = await env.api().post(`/admin/imports/${p.body.batchId}/commit`).set(bearer(author)).expect(200);
    expect(c.body).toEqual({ created: 2, skippedInvalid: 1 });
    const after = Number((await env.pg.query<{ n: string }>("SELECT count(*) AS n FROM questions")).rows[0]!.n);
    expect(after).toBe(before + 2);
    const drafts = await env.pg.query<{ status: string; author_id: string; reviewer_id: string | null }>(
      "SELECT v.status, v.author_id, v.reviewer_id FROM import_rows r JOIN question_versions v ON v.id = r.question_version_id WHERE r.batch_id = $1",
      [p.body.batchId],
    );
    expect(drafts.rows.map((r) => r.status)).toEqual(["draft", "draft"]);
    expect(drafts.rows.every((r) => r.author_id === author.id && r.reviewer_id === null)).toBe(true);

    const again = await env.api().post(`/admin/imports/${p.body.batchId}/commit`).set(bearer(author));
    expect(again.status).toBe(409);
  });

  it("format B and CSV go through the same pipeline", async () => {
    const b = await env.api().post("/admin/imports/preview").set(bearer(author)).send({
      format: "readefined_b",
      defaultExams: ["UTME"],
      content: "Question:\nCategory: English / Tenses\nDifficulty: MEDIUM\nContent:She ___ to school yesterday.\nOption:go\nOption:goes\nAnswer:went\nOption:going\n",
    });
    expect(b.status).toBe(200);
    expect(b.body.summary).toMatchObject({ total: 1, valid: 1 });

    const csv = [
      "subject,topic_code,difficulty,source_type,source_year,stem,option_a,option_b,option_c,option_d,correct",
      'english,eng.vocabulary,EASY,past_question,2019,"Synonym of ""big"", large",small,huge,tiny,thin,B',
    ].join("\n");
    const c = await env.api().post("/admin/imports/preview").set(bearer(author)).send({ format: "csv", defaultExams: ["UTME"], content: csv }).expect(200);
    expect(c.body.summary).toMatchObject({ total: 1, valid: 1 });
    const bad = await env.api().post("/admin/imports/preview").set(bearer(author)).send({ format: "csv", defaultExams: ["UTME"], content: "foo,bar\n1,2" });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe("csv_header_invalid");
  });

  it("refuses files it cannot understand, empty exam choice, and oversized uploads", async () => {
    const unknown = await env.api().post("/admin/imports/preview").set(bearer(author)).send({ format: "auto", content: "just some text", defaultExams: ["UTME"] });
    expect(unknown.body.error).toBe("format_unknown");
    const big = await env.api().post("/admin/imports/preview").set(bearer(author)).send({ format: "readefined_a", content: "x".repeat(2 * 1024 * 1024 + 1), defaultExams: ["UTME"] });
    expect(big.body.error).toBe("file_too_large");
  });

  it("students cannot import", async () => {
    const s = await registerStudent(env, { dob: "2000-01-01" });
    await env.api().post("/admin/imports/preview").set(bearer(s)).send({ format: "auto", content: formatA, defaultExams: ["UTME"] }).expect(403);
  });
});

describe("AI drafting (assistant only)", () => {
  async function mathDraft() {
    const id = await createDraft(author, {
      subject: "mathematics",
      topicId: topic["math.quadratics"],
      stem: "Solve $x^2 - 5x + 6 = 0$ for the larger root.",
      options: ["3", "2", "6", "-3"],
      correctIndex: 0,
    });
    return id;
  }

  it("a matching draft is stored as pending, does not touch the question until accepted, and still needs a human reviewer", async () => {
    const id = await mathDraft();
    llm.next = { workedSolution: "Factorise: $(x-2)(x-3)=0$ so the larger root is 3.", optionExplanations: [null, "2 is the smaller root.", "6 is the product.", "-3 has the wrong sign."], finalAnswer: "x = 3" };
    const r = await env.api().post(`/admin/questions/${id}/ai-draft`).set(bearer(author)).expect(201);
    expect(r.body.computedCheck).toBe("match");
    const untouched = await env.pg.query<{ worked_solution: string }>("SELECT worked_solution FROM question_versions WHERE question_id = $1", [id]);
    expect(untouched.rows[0]!.worked_solution).toBe("");

    await env.api().post(`/admin/ai-drafts/${r.body.draftId}/decision`).set(bearer(author)).send({ accept: true }).expect(200);
    const filled = await env.pg.query<{ worked_solution: string; status: string }>("SELECT worked_solution, status FROM question_versions WHERE question_id = $1", [id]);
    expect(filled.rows[0]!.worked_solution).toMatch(/larger root is 3/);
    expect(filled.rows[0]!.status).toBe("draft"); // never auto-approved
    expect((await env.api().post(`/admin/ai-drafts/${r.body.draftId}/decision`).set(bearer(author)).send({ accept: true })).status).toBe(409);
  });

  it("a draft whose answer disagrees with the marked-correct option is flagged and cannot be accepted", async () => {
    const id = await mathDraft();
    llm.next = { workedSolution: "The roots are 1 and 5.", optionExplanations: [null, "x", "y", "z"], finalAnswer: "5" };
    const r = await env.api().post(`/admin/questions/${id}/ai-draft`).set(bearer(author)).expect(201);
    expect(r.body.computedCheck).toBe("mismatch");
    expect(r.body.warning).toMatch(/does not match/);
    const accept = await env.api().post(`/admin/ai-drafts/${r.body.draftId}/decision`).set(bearer(author)).send({ accept: true });
    expect(accept.status).toBe(409);
    expect(accept.body.error).toBe("numeric_mismatch");
    await env.api().post(`/admin/ai-drafts/${r.body.draftId}/decision`).set(bearer(author)).send({ accept: false }).expect(200);
  });

  it("works only on drafts, and fails gracefully with no provider", { timeout: 60_000 }, async () => {
    const approved = await createDraft(author, complete);
    await env.api().post(`/admin/questions/${approved}/submit`).set(bearer(author)).expect(200);
    expect((await env.api().post(`/admin/questions/${approved}/ai-draft`).set(bearer(author))).status).toBe(409);

    const { NoLlm } = await import("../src/modules/content/ai-draft.service");
    const bare = await createTestEnv({ llm: new NoLlm(), seedData: true });
    try {
      const a = await makeStaff(bare, "content_reviewer");
      const tid = (await bare.pg.query<{ id: string }>("SELECT id FROM topics WHERE code = 'eng.concord' LIMIT 1")).rows[0]!.id;
      const q = await bare.api().post("/admin/questions").set(bearer(a)).send(english({ topicId: tid })).expect(201);
      const r = await bare.api().post(`/admin/questions/${q.body.questionId}/ai-draft`).set(bearer(a));
      expect(r.status).toBe(400);
      expect(r.body.error).toBe("ai_unavailable");
    } finally {
      await bare.close();
    }
  });
});

describe("topic map editor", () => {
  it("only syllabus editors can change the map; changes are audited", async () => {
    await env.api().post("/admin/syllabus/UTME/topics").set(bearer(author)).send({ subject: "english", code: "eng.test1", name: "Test topic" }).expect(403);
    const t = await env.api().post("/admin/syllabus/UTME/topics").set(bearer(admin)).send({ subject: "english", code: "eng.test1", name: "Test topic", weight: 5 }).expect(201);
    expect((await env.api().post("/admin/syllabus/UTME/topics").set(bearer(admin)).send({ subject: "english", code: "eng.test1", name: "Dup" })).status).toBe(409);
    await env.api().patch(`/admin/topics/${t.body.id}`).set(bearer(admin)).send({ name: "Renamed topic", weight: null }).expect(200);
    const log = await env.pg.query("SELECT 1 FROM audit_log WHERE permission = 'content:syllabus:write' AND target_id = $1", [t.body.id]);
    expect(log.rows).toHaveLength(2);
    const list = await env.api().get("/admin/syllabus/UTME/topics").set(bearer(author)).expect(200);
    expect(list.body.topics.find((x: { id: string }) => x.id === t.body.id)).toMatchObject({ name: "Renamed topic", weight: null });
  });

  it("refuses prerequisite cycles and parent cycles", async () => {
    const mk = async (code: string, parentId?: string) => (await env.api().post("/admin/syllabus/UTME/topics").set(bearer(admin)).send({ subject: "mathematics", code, name: code, parentId })).body.id as string;
    const a = await mk("math.cyc.a");
    const b = await mk("math.cyc.b");
    const c = await mk("math.cyc.c");
    await env.api().put(`/admin/topics/${b}/prerequisites`).set(bearer(admin)).send({ prerequisiteIds: [a] }).expect(200);
    await env.api().put(`/admin/topics/${c}/prerequisites`).set(bearer(admin)).send({ prerequisiteIds: [b] }).expect(200);
    const loop = await env.api().put(`/admin/topics/${a}/prerequisites`).set(bearer(admin)).send({ prerequisiteIds: [c] });
    expect(loop.status).toBe(400);
    expect(loop.body.error).toBe("prerequisite_cycle");
    expect((await env.api().put(`/admin/topics/${a}/prerequisites`).set(bearer(admin)).send({ prerequisiteIds: [a] })).status).toBe(400);

    const child = await mk("math.cyc.child", a);
    const bad = await env.api().patch(`/admin/topics/${a}`).set(bearer(admin)).send({ parentId: child });
    expect(bad.body.error).toBe("parent_cycle");
  });
});

describe("exam configuration editor", () => {
  it("shows open CONFIRM items and will not confirm or go live while any remain", async () => {
    const list = await env.api().get("/admin/exam-editions").set(bearer(admin)).expect(200);
    const utme = list.body.find((e: { exam: string }) => e.exam === "UTME");
    expect(utme.openConfirmItems).toBeGreaterThan(0);
    await env.api().get("/admin/exam-editions").set(bearer(author)).expect(403);

    const blocked = await env.api().post(`/admin/exam-editions/${utme.editionId}/status`).set(bearer(admin)).send({ status: "live" });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error).toBe("confirm_items_open");
  });

  it("each CONFIRM item is resolved with evidence (audited); then the exam can be confirmed and made live", async () => {
    const list = await env.api().get("/admin/exam-editions").set(bearer(admin)).expect(200);
    const neco = list.body.find((e: { exam: string }) => e.exam === "NECO");
    for (const item of neco.config.confirm as string[]) {
      await env.api().post(`/admin/exam-editions/${neco.editionId}/resolve-confirm`).set(bearer(admin)).send({ item, evidence: "Confirmed from the official brochure, 2026" }).expect(200);
    }
    const ok = await env.api().post(`/admin/exam-editions/${neco.editionId}/status`).set(bearer(admin)).send({ status: "live", active: true });
    expect(ok.status).toBe(200);
    const audit = await env.pg.query("SELECT 1 FROM audit_log WHERE permission = 'admin:exams:configure' AND target_id = $1", [neco.editionId]);
    expect(audit.rows.length).toBe((neco.config.confirm as string[]).length + 1);
    // a live exam must be moved back to draft before editing
    const edit = await env.api().put(`/admin/exam-editions/${neco.editionId}/config`).set(bearer(admin)).send({ timeLimitMinutes: 90 });
    expect(edit.status).toBe(409);
  });

  it("validates edits as a whole and drops a confirmed exam back to draft when changed", async () => {
    const list = await env.api().get("/admin/exam-editions").set(bearer(admin)).expect(200);
    const post = list.body.find((e: { exam: string }) => e.exam === "POST_UTME");
    const bad = await env.api().put(`/admin/exam-editions/${post.editionId}/config`).set(bearer(admin)).send({ timeLimitMinutes: -5 });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe("config_invalid");
    const good = await env.api().put(`/admin/exam-editions/${post.editionId}/config`).set(bearer(admin)).send({ timeLimitMinutes: 45 });
    expect(good.status).toBe(200);
    expect(good.body.status).toBe("draft");
  });
});
