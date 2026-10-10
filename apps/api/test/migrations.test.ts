import { PGlite } from "@electric-sql/pglite";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { loadMigrations, migrate } from "../src/db/migrate";

const MIGRATIONS = join(__dirname, "..", "migrations");
let db: PGlite;

const q = <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => db.query<T>(sql, params);
const id = async (sql: string, params: unknown[] = []) => (await q<{ id: string }>(sql, params)).rows[0]!.id;

let seq = 0;
const user = (over: { phone?: string | null; email?: string | null; nickname?: string } = {}) => {
  const n = ++seq;
  return id("INSERT INTO users (phone, email, nickname) VALUES ($1,$2,$3) RETURNING id", [
    over.phone === undefined ? `080${String(n).padStart(8, "0")}` : over.phone,
    over.email ?? null,
    over.nickname ?? `nick${n}x`,
  ]);
};

let fixture: { examId: string; editionId: string; topicId: string; policyId: string; author: string; reviewer: string };

beforeAll(async () => {
  db = new PGlite();
  await migrate(db, loadMigrations(MIGRATIONS));
  const examId = await id("INSERT INTO exams (code, name) VALUES ('UTME','UTME (JAMB)') RETURNING id");
  const editionId = await id(`INSERT INTO exam_editions (exam_id, year, config) VALUES ($1, 2027, '{"confirm":["check JAMB brochure"]}') RETURNING id`, [examId]);
  await q("INSERT INTO subjects (code, name, uses_latex) VALUES ('mathematics','Mathematics', true), ('english','Use of English', false)");
  const sv = await id("INSERT INTO syllabus_versions (exam_id, year) VALUES ($1, 2027) RETURNING id", [examId]);
  const topicId = await id("INSERT INTO topics (syllabus_version_id, subject, code, name) VALUES ($1,'mathematics','math.quadratics','Quadratic Equations') RETURNING id", [sv]);
  const policyId = await id("INSERT INTO policy_versions (kind, version) VALUES ('privacy','2027-01') RETURNING id");
  fixture = { examId, editionId, topicId, policyId, author: await user(), reviewer: await user() };
}, 60_000);

describe("migration runner", () => {
  it("is idempotent and records checksums", async () => {
    expect(await migrate(db, loadMigrations(MIGRATIONS))).toEqual([]);
    const rows = (await q<{ name: string }>("SELECT name FROM schema_migrations")).rows;
    expect(rows.map((r) => r.name)).toEqual(["001_foundations.sql", "002_auth_support.sql", "003_sessions.sql", "004_reports_targets.sql", "005_practice.sql", "006_billing.sql", "007_classes.sql", "008_gamification.sql", "009_sharing.sql", "010_notifications_analytics_results.sql", "011_data_requests.sql"]);
  });

  it("refuses a migration that was edited after being applied", async () => {
    const tampered = loadMigrations(MIGRATIONS).map((m) => ({ ...m, sql: m.sql + "\n-- sneaky", checksum: "different" }));
    await expect(migrate(db, tampered)).rejects.toThrow(/changed after it was applied/);
  });

  it("rolls back a failing migration completely", async () => {
    const bad = { name: "999_bad.sql", sql: "CREATE TABLE should_not_exist (id int); SELECT 1/0;", checksum: "x" };
    await expect(migrate(db, [...loadMigrations(MIGRATIONS), bad])).rejects.toThrow(/999_bad.sql failed/);
    const t = await q("SELECT to_regclass('should_not_exist') AS t");
    expect((t.rows[0] as { t: unknown }).t).toBeNull();
  });
});

describe("users and roles", () => {
  it("needs a phone or an email", async () => {
    await expect(q("INSERT INTO users (nickname) VALUES ('nobody1')")).rejects.toThrow(/users_contact/);
  });
  it("nicknames are 3-20 chars and unique ignoring case", async () => {
    await expect(user({ nickname: "ab" })).rejects.toThrow(/users_nickname_len/);
    await user({ nickname: "SquadAlpha" });
    await expect(user({ nickname: "squadalpha" })).rejects.toThrow(/users_nickname_uq/);
  });
  it("phone and email are unique (email case-insensitive)", async () => {
    await user({ phone: "08099990001" });
    await expect(user({ phone: "08099990001" })).rejects.toThrow(/users_phone_uq/);
    await user({ phone: null, email: "Ada@Example.com" });
    await expect(user({ phone: null, email: "ada@example.com" })).rejects.toThrow(/users_email_uq/);
  });
  it("a deleted user frees the phone number and nickname", async () => {
    const u = await user({ phone: "08099990002", nickname: "Reusable" });
    await q("UPDATE users SET deleted_at = now(), status = 'deleted' WHERE id = $1", [u]);
    await expect(user({ phone: "08099990002", nickname: "Reusable" })).resolves.toBeTruthy();
  });
  it("teachers and school admins must belong to a school", async () => {
    const u = await user();
    await expect(q("INSERT INTO user_roles (user_id, role) VALUES ($1,'teacher')", [u])).rejects.toThrow(/role_school/);
    await expect(q("INSERT INTO user_roles (user_id, role) VALUES ($1,'school_admin')", [u])).rejects.toThrow(/role_school/);
    await q("INSERT INTO user_roles (user_id, role) VALUES ($1,'student')", [u]);
    const s = await id("INSERT INTO schools (name) VALUES ('Govt College') RETURNING id");
    await q("INSERT INTO user_roles (user_id, role, school_id) VALUES ($1,'teacher',$2)", [u, s]);
    await expect(q("INSERT INTO user_roles (user_id, role, school_id) VALUES ($1,'teacher',$2)", [u, s])).rejects.toThrow(/user_roles_uq/);
  });
  it("a parent cannot link to themselves", async () => {
    const u = await user();
    await expect(q("INSERT INTO parent_links (parent_id, student_id, method) VALUES ($1,$1,'invite_code')", [u])).rejects.toThrow();
  });
  it("OTP codes are stored hashed with an attempt counter", async () => {
    await q("INSERT INTO otp_challenges (target, purpose, code_hash, expires_at) VALUES ('08011112222','signup','hash', now() + interval '5 min')");
    await expect(q("INSERT INTO otp_challenges (target, purpose, code_hash, expires_at, attempts) VALUES ('x','signup','h', now(), -1)")).rejects.toThrow();
    await expect(q("INSERT INTO otp_challenges (target, purpose, code_hash, expires_at) VALUES ('x','sms_spam','h', now())")).rejects.toThrow();
  });
});

describe("consent records (NDPA)", () => {
  const consent = (student: string, over: Record<string, unknown> = {}) => {
    const c = { type: "parent", by: null as string | null, school: null as string | null, purpose: "account_processing", method: "otp_sms", ...over };
    return q(
      `INSERT INTO consents (student_id, purpose, granted_by_type, granted_by_user_id, granted_by_school_id, method, policy_version_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [student, c.purpose, c.type, c.by, c.school, c.method, fixture.policyId],
    );
  };

  it("a parent's consent records who gave it, how, and which policy version", async () => {
    const child = await user();
    const parent = await user();
    const r = await consent(child, { by: parent });
    expect(r.rows).toHaveLength(1);
    const row = (await q<{ method: string; granted_at: Date; policy_version_id: string }>("SELECT method, granted_at, policy_version_id FROM consents WHERE student_id = $1", [child])).rows[0]!;
    expect(row).toMatchObject({ method: "otp_sms", policy_version_id: fixture.policyId });
    expect(row.granted_at).toBeInstanceOf(Date);
  });
  it("a parent consent must name a parent who is not the student", async () => {
    const child = await user();
    await expect(consent(child, { by: null })).rejects.toThrow(/consent_grantor/);
    await expect(consent(child, { by: child })).rejects.toThrow(/consent_grantor/);
  });
  it("self consent must be by the student themselves", async () => {
    const adult = await user();
    const other = await user();
    await expect(consent(adult, { type: "self", by: other })).rejects.toThrow(/consent_grantor/);
    await expect(consent(adult, { type: "self", by: adult })).resolves.toBeTruthy();
  });
  it("school consent must name the school", async () => {
    const child = await user();
    await expect(consent(child, { type: "school", method: "school_bulk_agreement" })).rejects.toThrow(/consent_grantor/);
    const s = await id("INSERT INTO schools (name) VALUES ('Bulk School') RETURNING id");
    await expect(consent(child, { type: "school", method: "school_bulk_agreement", school: s })).resolves.toBeTruthy();
  });
  it("consent can be withdrawn but not before it was given", async () => {
    const child = await user();
    const parent = await user();
    const cid = (await consent(child, { by: parent })).rows[0] as { id: string };
    await expect(q("UPDATE consents SET withdrawn_at = granted_at - interval '1 day' WHERE id = $1", [cid.id])).rejects.toThrow(/consent_withdrawn_after/);
    await q("UPDATE consents SET withdrawn_at = now() WHERE id = $1", [cid.id]);
  });
  it("only known purposes and methods are accepted", async () => {
    const child = await user();
    const parent = await user();
    await expect(consent(child, { by: parent, purpose: "sell_data" })).rejects.toThrow();
    await expect(consent(child, { by: parent, method: "tick_box_pre_ticked" })).rejects.toThrow();
  });
});

describe("school licences", () => {
  const licence = (seats: number, waiver = false) =>
    q(
      `INSERT INTO school_licences (school_id, seats_purchased, pilot_waiver, price_per_seat_kobo, billing_cycle, period_start, period_end)
       VALUES ((SELECT id FROM schools LIMIT 1), $1, $2, 300000, 'year', '2027-01-01', '2027-12-31') RETURNING id`,
      [seats, waiver],
    );

  it("minimum 50 seats unless a pilot waiver is set", async () => {
    await id("INSERT INTO schools (name) VALUES ('Licence School') RETURNING id");
    await expect(licence(49)).rejects.toThrow(/licence_min_seats/);
    await expect(licence(50)).resolves.toBeTruthy();
    await expect(licence(10, true)).resolves.toBeTruthy();
  });

  it("a student can hold only one active seat", async () => {
    const lic = ((await licence(50)).rows[0] as { id: string }).id;
    const stu = await user();
    await q("INSERT INTO licence_seats (licence_id, student_id) VALUES ($1,$2)", [lic, stu]);
    await expect(q("INSERT INTO licence_seats (licence_id, student_id) VALUES ($1,$2)", [lic, stu])).rejects.toThrow(/licence_seats_active_uq/);
    await q("UPDATE licence_seats SET released_at = now() WHERE student_id = $1", [stu]);
    await expect(q("INSERT INTO licence_seats (licence_id, student_id) VALUES ($1,$2)", [lic, stu])).resolves.toBeTruthy();
  });
});

describe("exam configuration", () => {
  it("an edition cannot go live while CONFIRM items are open", async () => {
    await expect(q("UPDATE exam_editions SET status = 'live' WHERE id = $1", [fixture.editionId])).rejects.toThrow(/edition_live_requires_confirmed/);
    await q(`UPDATE exam_editions SET config = '{"confirm":[]}', status = 'live' WHERE id = $1`, [fixture.editionId]);
  });
  it("one edition per exam and year", async () => {
    await expect(q(`INSERT INTO exam_editions (exam_id, year, config) VALUES ($1, 2027, '{}')`, [fixture.examId])).rejects.toThrow();
    await expect(q(`INSERT INTO exam_editions (exam_id, year, config) VALUES ($1, 2028, '{}')`, [fixture.examId])).resolves.toBeTruthy();
  });
  it("topic codes are unique within a syllabus version and prerequisites cannot be self-referential", async () => {
    const sv = (await q<{ id: string }>("SELECT id FROM syllabus_versions LIMIT 1")).rows[0]!.id;
    await expect(q("INSERT INTO topics (syllabus_version_id, subject, code, name) VALUES ($1,'mathematics','math.quadratics','Dup')", [sv])).rejects.toThrow();
    await expect(q("INSERT INTO topic_prerequisites (topic_id, prerequisite_topic_id) VALUES ($1,$1)", [fixture.topicId])).rejects.toThrow();
  });
});

describe("question bank", () => {
  const OPTIONS = JSON.stringify(["$x=2,3$", "$x=-2,-3$", "$x=1,6$", "$x=-1,-6$"]);

  async function newQuestion() {
    return id("INSERT INTO questions (created_by) VALUES ($1) RETURNING id", [fixture.author]);
  }
  function version(questionId: string, over: Record<string, unknown> = {}) {
    const v = {
      version: 1,
      options: OPTIONS,
      correct: 0,
      status: "draft",
      reviewer: null as string | null,
      reviewedAt: null as string | null,
      solution: "Factorise: $(x-2)(x-3)=0$",
      difficulty: 3,
      sourceType: "original",
      sourceYear: null as number | null,
      ...over,
    };
    return id(
      `INSERT INTO question_versions
       (question_id, version, subject, topic_id, difficulty, source_type, source_year, stem, options, correct_index, worked_solution, status, author_id, reviewer_id, reviewed_at)
       VALUES ($1,$2,'mathematics',$3,$4,$5,$6,'Solve $x^2-5x+6=0$',$7::jsonb,$8,$9,$10,$11,$12,$13) RETURNING id`,
      [questionId, v.version, fixture.topicId, v.difficulty, v.sourceType, v.sourceYear, v.options, v.correct, v.solution, v.status, fixture.author, v.reviewer, v.reviewedAt],
    );
  }
  const approvedProps = () => ({ status: "approved", reviewer: fixture.reviewer, reviewedAt: new Date().toISOString() });

  it("stores a valid draft", async () => {
    await expect(version(await newQuestion())).resolves.toBeTruthy();
  });
  it("accepts 4 or 5 options only, with the correct index inside the list", async () => {
    const qn = await newQuestion();
    await expect(version(qn, { options: JSON.stringify(["a", "b", "c"]) })).rejects.toThrow(/qv_option_count/);
    await expect(version(qn, { options: JSON.stringify(["a", "b", "c", "d", "e", "f"]) })).rejects.toThrow(/qv_option_count/);
    await expect(version(qn, { correct: 4 })).rejects.toThrow(/qv_correct_in_range/);
    await expect(version(qn, { correct: -1 })).rejects.toThrow(/qv_correct_in_range/);
    await expect(version(qn, { options: JSON.stringify(["a", "b", "c", "d", "e"]), correct: 4 })).resolves.toBeTruthy();
  });
  it("difficulty is 1-5 and past questions need a year", async () => {
    const qn = await newQuestion();
    await expect(version(qn, { difficulty: 6 })).rejects.toThrow(/difficulty/);
    await expect(version(qn, { sourceType: "past_question" })).rejects.toThrow(/qv_past_year/);
    await expect(version(qn, { sourceType: "past_question", sourceYear: 2019 })).resolves.toBeTruthy();
  });
  it("approval requires a DIFFERENT reviewer, a review date and a worked solution", async () => {
    const qn = await newQuestion();
    await expect(version(qn, { status: "approved" })).rejects.toThrow(/qv_approval_needs_other_reviewer/);
    await expect(version(qn, { status: "approved", reviewer: fixture.author, reviewedAt: new Date().toISOString() })).rejects.toThrow(/qv_approval_needs_other_reviewer/);
    await expect(version(qn, { ...approvedProps(), solution: "   " })).rejects.toThrow(/qv_approval_needs_solution/);
    await expect(version(qn, approvedProps())).resolves.toBeTruthy();
  });
  it("only one approved version per question", async () => {
    const qn = await newQuestion();
    await version(qn, approvedProps());
    await expect(version(qn, { ...approvedProps(), version: 2 })).rejects.toThrow(/qv_one_approved_uq/);
    await expect(version(qn, { version: 2 })).resolves.toBeTruthy(); // a draft of the next version is fine
  });
  it("approved content is immutable, but can be retired", async () => {
    const qn = await newQuestion();
    const v = await version(qn, approvedProps());
    await expect(q("UPDATE question_versions SET stem = 'sneaky edit' WHERE id = $1", [v])).rejects.toThrow(/immutable/);
    await expect(q("UPDATE question_versions SET correct_index = 1 WHERE id = $1", [v])).rejects.toThrow(/immutable/);
    await expect(q("UPDATE question_versions SET worked_solution = 'x' WHERE id = $1", [v])).rejects.toThrow(/immutable/);
    await expect(q("UPDATE question_versions SET status = 'draft' WHERE id = $1", [v])).rejects.toThrow(/can only be retired/);
    // data-driven recalibration of difficulty is allowed
    await q("UPDATE question_versions SET difficulty = 4, difficulty_source = 'data' WHERE id = $1", [v]);
    await q("UPDATE question_versions SET status = 'retired', retired_reason = 'withdrawn' WHERE id = $1", [v]);
    await expect(q("UPDATE question_versions SET status = 'approved' WHERE id = $1", [v])).rejects.toThrow(/cannot be reactivated/);
  });
  it("a new version can replace the approved one, which is then retired as superseded", async () => {
    const qn = await newQuestion();
    const v1 = await version(qn, approvedProps());
    const v2 = await version(qn, { version: 2 });
    await q("UPDATE question_versions SET status = 'retired', retired_reason = 'superseded' WHERE id = $1", [v1]);
    await q("UPDATE question_versions SET status='approved', reviewer_id=$2, reviewed_at=now() WHERE id = $1", [v2, fixture.reviewer]);
    const served = await q("SELECT version FROM question_versions WHERE question_id = $1 AND status = 'approved'", [qn]);
    expect(served.rows).toEqual([{ version: 2 }]);
  });
  it("deleting a question cascades to its versions and reports", async () => {
    const qn = await newQuestion();
    await version(qn);
    await q("INSERT INTO question_reports (question_id, reason) VALUES ($1,'answer looks wrong')", [qn]);
    await q("DELETE FROM questions WHERE id = $1", [qn]);
    expect((await q("SELECT 1 FROM question_versions WHERE question_id = $1", [qn])).rows).toHaveLength(0);
  });
  it("error reports need a reason", async () => {
    const qn = await newQuestion();
    await expect(q("INSERT INTO question_reports (question_id, reason) VALUES ($1,'  ')", [qn])).rejects.toThrow();
  });
});

describe("audit log", () => {
  it("is append-only: no update, delete or truncate", async () => {
    await q("INSERT INTO audit_log (actor_id, actor_role, permission, target_type, target_id, after) VALUES ($1,'platform_admin','admin:pricing:write','plan','premium_month','{\"price\":150000}')", [fixture.author]);
    await expect(q("UPDATE audit_log SET actor_role = 'student'")).rejects.toThrow(/append-only/);
    await expect(q("DELETE FROM audit_log")).rejects.toThrow(/append-only/);
    await expect(q("TRUNCATE audit_log")).rejects.toThrow(/append-only/);
    expect((await q("SELECT 1 FROM audit_log")).rows.length).toBeGreaterThan(0);
  });
  it("survives deletion of the actor (no FK on actor_id)", async () => {
    const u = await user();
    await q("INSERT INTO audit_log (actor_id, actor_role, permission, target_type, target_id) VALUES ($1,'platform_admin','admin:users:support','user','x')", [u]);
    await q("DELETE FROM users WHERE id = $1", [u]);
    expect((await q("SELECT 1 FROM audit_log WHERE actor_id = $1", [u])).rows).toHaveLength(1);
  });
});
