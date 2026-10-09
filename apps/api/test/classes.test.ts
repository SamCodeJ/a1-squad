import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Account, TestEnv, answerAll, bearer, createTestEnv, e164, grantPlan, loginWithOtp, makeStaff, registerStudent, seedBank, uniquePhone } from "./helpers";
import { dueWeek, mondayOf, ParentReportService } from "../src/modules/classes/parent-report.service";
import { parseCsv } from "../src/modules/classes/school-dashboard.service";

vi.setConfig({ testTimeout: 60_000 });
const BASE_TIME = new Date("2026-10-09T09:00:00Z"); // Friday
const DAY = 86_400_000;
const UTME4 = ["english", "mathematics", "physics", "chemistry"];

let env: TestEnv;
let schoolA: string;
let schoolB: string;
let adminA: Account;
let adminB: Account;
let teacherA: Account; // school A
let teacherA2: Account; // school A, another teacher
let teacherB: Account; // school B
let platform: Account;

beforeAll(async () => {
  env = await createTestEnv();
  await seedBank(env, { english: 140, mathematics: 90, physics: 90, chemistry: 90 });
  schoolA = await makeSchool("Alpha College");
  schoolB = await makeSchool("Beta College");
  await licence(schoolA, 60);
  adminA = await makeStaff(env, "school_admin", { schoolId: schoolA, nickname: "AlphaAdmin" });
  adminB = await makeStaff(env, "school_admin", { schoolId: schoolB, nickname: "BetaAdmin" });
  teacherA = await makeStaff(env, "teacher", { schoolId: schoolA, nickname: "MrAlpha" });
  teacherA2 = await makeStaff(env, "teacher", { schoolId: schoolA, nickname: "MsAlpha" });
  teacherB = await makeStaff(env, "teacher", { schoolId: schoolB, nickname: "MrBeta" });
  platform = await makeStaff(env, "platform_admin", { nickname: "ClassPlatform" });
}, 240_000);
afterAll(() => env.close());
beforeEach(() => {
  env.rates.reset();
  env.clock.set(new Date(BASE_TIME));
});

// ------------------------------------------------------------------ helpers

async function makeSchool(name: string) {
  return (await env.pg.query<{ id: string }>("INSERT INTO schools (name, status) VALUES ($1,'active') RETURNING id", [name])).rows[0]!.id;
}
async function licence(schoolId: string, seats: number, o: { end?: string; pilot?: boolean; status?: string } = {}) {
  return (
    await env.pg.query<{ id: string }>(
      `INSERT INTO school_licences (school_id, seats_purchased, pilot_waiver, price_per_seat_kobo, billing_cycle, period_start, period_end, status)
       VALUES ($1,$2,$3,300000,'year','2026-09-01',$4,$5) RETURNING id`,
      [schoolId, seats, o.pilot ?? false, o.end ?? "2027-08-31", o.status ?? "active"],
    )
  ).rows[0]!.id;
}
const examsBody = { exams: [{ exam: "UTME", subjects: UTME4, primary: true }] };

/** An adult student at a school, registered for UTME. */
async function adult(schoolId: string | null = schoolA): Promise<Account> {
  const s = await registerStudent(env, { dob: "2000-01-01" });
  await env.api().put("/me/exams").set(bearer(s)).send(examsBody).expect(200);
  if (schoolId) await env.api().put("/me/profile").set(bearer(s)).send({ schoolId }).expect(200);
  return s;
}

async function makeParent(children: Account[], o: { email?: string } = {}): Promise<Account> {
  const phone = uniquePhone();
  const nickname = `Parent${Math.random().toString(36).slice(2, 8)}`;
  const u = await env.pg.query<{ id: string }>("INSERT INTO users (phone, email, nickname, status) VALUES ($1,$2,$3,'active') RETURNING id", [e164(phone), o.email ?? null, nickname]);
  await env.pg.query("INSERT INTO user_roles (user_id, role, verified_at) VALUES ($1,'parent', now())", [u.rows[0]!.id]);
  for (const c of children) await env.pg.query("INSERT INTO parent_links (parent_id, student_id, status, method) VALUES ($1,$2,'active','invite_code')", [u.rows[0]!.id, c.id]);
  return loginWithOtp(env, phone, u.rows[0]!.id, nickname);
}

/** A child (under 18) whose parent has confirmed the account in the app. */
async function child(schoolId: string | null = schoolA): Promise<{ s: Account; parent: Account }> {
  const s = await registerStudent(env, { dob: "2010-03-01" });
  const parent = await makeParent([s]);
  await env.api().post(`/parent/children/${s.id}/consent`).set(bearer(parent)).send({ allowParentReports: true }).expect(200);
  await env.api().put("/me/exams").set(bearer(s)).send(examsBody).expect(200);
  if (schoolId) await env.api().put("/me/profile").set(bearer(s)).send({ schoolId }).expect(200);
  return { s, parent };
}

async function newClass(teacher: Account, name = "SS3 Science", exam = "UTME") {
  const r = await env.api().post("/classes").set(bearer(teacher)).send({ name, exam }).expect(201);
  const inv = await env.api().post(`/classes/${r.body.id}/invite`).set(bearer(teacher)).expect(200);
  return { id: r.body.id as string, code: inv.body.code as string };
}
const join = (s: Account, code: string) => env.api().post("/classes/join").set(bearer(s)).send({ code });
async function joinAll(code: string, ...students: Account[]) {
  for (const s of students) await join(s, code).expect(200);
}

/** The usual route for an adult: they agree, then the school gives them a seat. */
async function shareAndSeat(admin: Account, ...students: Account[]) {
  for (const s of students) await env.api().post("/me/school-sharing").set(bearer(s)).expect(200);
  const r = await env.api().post("/school/seats").set(bearer(admin)).send({ studentIds: students.map((s) => s.id) }).expect(201);
  expect(r.body.skipped).toEqual([]);
}

async function finishDiagnostic(s: Account, mode: "correct" | "wrong" | number = "correct") {
  const r = await env.api().post("/sessions").set(bearer(s)).send({ kind: "diagnostic", exam: "UTME" }).expect(201);
  await answerAll(env, s, r.body.session.id, mode);
  await env.api().post(`/sessions/${r.body.session.id}/submit`).set(bearer(s)).send({}).expect(200);
  return r.body.session.id as string;
}
const overview = (teacher: Account, classId: string) => env.api().get(`/classes/${classId}/overview`).set(bearer(teacher));
const audit = async (permission: string) => (await env.pg.query<{ after: Record<string, unknown> }>("SELECT after FROM audit_log WHERE permission = $1 ORDER BY at DESC", [permission])).rows;
const binary = (res: NodeJS.ReadableStream, cb: (e: Error | null, b: Buffer) => void) => {
  const chunks: Buffer[] = [];
  res.on("data", (c: Buffer) => chunks.push(c));
  res.on("end", () => cb(null, Buffer.concat(chunks)));
};

// ------------------------------------------------------------------ pure helpers

describe("report timing and CSV parsing", () => {
  it("finds the Monday of a week", () => {
    expect(mondayOf("2026-10-11")).toBe("2026-10-05"); // Sunday
    expect(mondayOf("2026-10-05")).toBe("2026-10-05"); // Monday
    expect(mondayOf("2026-10-09")).toBe("2026-10-05"); // Friday
  });

  it("sends the weekly report on Sunday evening, never in quiet hours, with a Monday catch-up", () => {
    expect(dueWeek(new Date("2026-10-11T16:59:00Z"))).toBeNull(); // 17:59 Lagos
    expect(dueWeek(new Date("2026-10-11T17:00:00Z"))).toBe("2026-10-05"); // 18:00 Lagos
    expect(dueWeek(new Date("2026-10-11T20:59:00Z"))).toBe("2026-10-05");
    expect(dueWeek(new Date("2026-10-11T21:00:00Z"))).toBeNull(); // 22:00 Lagos: quiet hours
    expect(dueWeek(new Date("2026-10-12T04:59:00Z"))).toBeNull(); // 05:59 Monday
    expect(dueWeek(new Date("2026-10-12T05:00:00Z"))).toBe("2026-10-05"); // 06:00 Monday catches up the week that ended
    expect(dueWeek(new Date("2026-10-09T09:00:00Z"))).toBeNull(); // a Friday
  });

  it("parses quoted fields, CRLF line ends and a leading byte-order mark", () => {
    expect(parseCsv('\uFEFFa,b\r\n"x, y","say ""hi"""\n\n1,2')).toEqual([["a", "b"], ["x, y", 'say "hi"'], ["1", "2"]]);
  });
});

// ------------------------------------------------------------------ classes and joining

describe("classes: creating, inviting and joining", () => {
  it("a verified teacher creates a class and gets a class code", async () => {
    const c = await newClass(teacherA);
    expect(c.code).toMatch(/^[A-Z2-9]{8}$/);
    const mine = await env.api().get("/classes").set(bearer(teacherA)).expect(200);
    expect(mine.body.classes.some((x: { id: string }) => x.id === c.id)).toBe(true);
    // asking again gives the same still-valid code
    const again = await env.api().post(`/classes/${c.id}/invite`).set(bearer(teacherA)).expect(200);
    expect(again.body.code).toBe(c.code);
  });

  it("an unverified teacher, a student and a parent cannot create classes", async () => {
    const phone = uniquePhone();
    const u = await env.pg.query<{ id: string }>("INSERT INTO users (phone, nickname, status) VALUES ($1,'Unverified1','active') RETURNING id", [e164(phone)]);
    await env.pg.query("INSERT INTO user_roles (user_id, role, school_id) VALUES ($1,'teacher',$2)", [u.rows[0]!.id, schoolA]);
    const unverified = await loginWithOtp(env, phone, u.rows[0]!.id, "Unverified1");
    await env.api().post("/classes").set(bearer(unverified)).send({ name: "Sneaky", exam: "UTME" }).expect(403);
    const s = await adult();
    await env.api().post("/classes").set(bearer(s)).send({ name: "Student class", exam: "UTME" }).expect(403);
    await env.api().post("/classes").send({ name: "Anonymous", exam: "UTME" }).expect(401);
  });

  it("a student joins with the code, once; a wrong code is refused kindly", async () => {
    const c = await newClass(teacherA);
    const s = await adult();
    const r = await join(s, c.code).expect(200);
    expect(r.body).toMatchObject({ classId: c.id, school: "Alpha College", alreadyMember: false });
    expect((await join(s, c.code).expect(200)).body.alreadyMember).toBe(true);
    const bad = await join(s, "ZZZZZZZZ").expect(400);
    expect(bad.body.error).toBe("code_invalid");
    const mine = await env.api().get("/me/classes").set(bearer(s)).expect(200);
    expect(mine.body.classes).toHaveLength(1);
  });

  it("joining sets the school on a profile that had none, but a different school is refused", async () => {
    const c = await newClass(teacherA);
    const noSchool = await adult(null);
    await join(noSchool, c.code).expect(200);
    const p = await env.pg.query<{ school_id: string }>("SELECT school_id FROM student_profiles WHERE user_id = $1", [noSchool.id]);
    expect(p.rows[0]!.school_id).toBe(schoolA);
    const elsewhere = await adult(schoolB);
    const r = await join(elsewhere, c.code).expect(409);
    expect(r.body.error).toBe("different_school");
  });

  it("a child who has not been confirmed by a parent cannot join", async () => {
    const c = await newClass(teacherA);
    const s = await registerStudent(env, { dob: "2010-03-01" });
    await join(s, c.code).expect(403);
  });

  it("class codes are rate limited", async () => {
    const s = await adult();
    for (let i = 0; i < 10; i++) await join(s, "ZZZZZZZZ").expect(400);
    await join(s, "ZZZZZZZZ").expect(429);
  });

  it("only the class's own teacher and their school's admin can see a class", async () => {
    const c = await newClass(teacherA);
    await env.api().get(`/classes/${c.id}/members`).set(bearer(teacherA)).expect(200);
    await env.api().get(`/classes/${c.id}/members`).set(bearer(adminA)).expect(200);
    await env.api().get(`/classes/${c.id}/members`).set(bearer(teacherA2)).expect(404); // another teacher at the same school
    await env.api().get(`/classes/${c.id}/members`).set(bearer(teacherB)).expect(404);
    await env.api().get(`/classes/${c.id}/members`).set(bearer(adminB)).expect(404);
    await env.api().get(`/classes/${c.id}/overview`).set(bearer(platform)).expect(403);
    const s = await adult();
    await env.api().get(`/classes/${c.id}/members`).set(bearer(s)).expect(403);
  });

  it("the teacher can remove a student and students can leave", async () => {
    const c = await newClass(teacherA);
    const [a, b] = [await adult(), await adult()];
    await joinAll(c.code, a, b);
    await env.api().delete(`/classes/${c.id}/members/${a.id}`).set(bearer(teacherA)).expect(200);
    await env.api().post(`/me/classes/${c.id}/leave`).set(bearer(b)).expect(200);
    const m = await env.api().get(`/classes/${c.id}/members`).set(bearer(teacherA)).expect(200);
    expect(m.body.members).toEqual([]);
    await env.api().post(`/me/classes/${c.id}/leave`).set(bearer(b)).expect(404);
  });

  it("an archived class accepts no new students or work", async () => {
    const c = await newClass(teacherA);
    await env.api().post(`/classes/${c.id}/archive`).set(bearer(teacherA)).expect(200);
    const s = await adult();
    await join(s, c.code).expect(400);
    await env.api().post(`/classes/${c.id}/invite`).set(bearer(teacherA)).expect(409);
  });
});

// ------------------------------------------------------------------ who may see results

describe("a teacher sees a student's results only when the student shares them with the school", () => {
  it("not at all by joining a class; only with a seat AND consent; and it stops when consent is withdrawn", async () => {
    const c = await newClass(teacherA);
    const s = await adult();
    await joinAll(c.code, s);
    await finishDiagnostic(s);

    let o = (await overview(teacherA, c.id).expect(200)).body;
    expect(o).toMatchObject({ members: 1, resultsShared: 0, resultsNotShared: 1 });
    expect(o.byRisk.not_enough_data).toEqual([]);
    expect(JSON.stringify(o)).not.toContain(s.nickname); // nothing about the student leaks
    let detail = (await env.api().get(`/classes/${c.id}/students/${s.id}`).set(bearer(teacherA)).expect(200)).body;
    expect(detail).toMatchObject({ resultsShared: false });
    expect(detail).not.toHaveProperty("prediction");

    // a seat without consent is refused
    const noConsent = await env.api().post("/school/seats").set(bearer(adminA)).send({ studentIds: [s.id] }).expect(201);
    expect(noConsent.body.skipped).toEqual([{ studentId: s.id, reason: "consent_required" }]);

    // an adult agrees, then gets the seat
    await env.api().post("/me/school-sharing").set(bearer(s)).expect(200);
    await env.api().post("/school/seats").set(bearer(adminA)).send({ studentIds: [s.id] }).expect(201);
    o = (await overview(teacherA, c.id).expect(200)).body;
    expect(o).toMatchObject({ resultsShared: 1, resultsNotShared: 0 });
    expect(Object.values(o.byRisk).flat()).toEqual([{ id: s.id, nickname: s.nickname }]);
    detail = (await env.api().get(`/classes/${c.id}/students/${s.id}`).set(bearer(teacherA)).expect(200)).body;
    expect(detail.resultsShared).toBe(true);
    expect(detail.recentTests).toHaveLength(1);

    // the student stops sharing: gone at once
    await env.api().delete("/me/school-sharing").set(bearer(s)).expect(200);
    o = (await overview(teacherA, c.id).expect(200)).body;
    expect(o.resultsShared).toBe(0);
    expect((await env.api().get(`/classes/${c.id}/students/${s.id}`).set(bearer(teacherA))).body.resultsShared).toBe(false);
    // and the school cannot see it either
    expect((await env.api().get("/school/overview").set(bearer(adminA)).expect(200)).body.atRiskStudents.some((x: { studentId: string }) => x.studentId === s.id)).toBe(false);
  });

  it("an expired licence or released seat means nothing is shared", async () => {
    const lic = await licence(schoolB, 5, { pilot: true, end: "2026-10-20" });
    const c = await newClass(teacherB);
    const s = await adult(schoolB);
    await joinAll(c.code, s);
    await shareAndSeat(adminB, s);
    expect((await overview(teacherB, c.id).expect(200)).body.resultsShared).toBe(1);
    env.clock.set(new Date("2026-10-21T09:00:00Z")); // the licence ended yesterday
    expect((await overview(teacherB, c.id).expect(200)).body.resultsShared).toBe(0);
    env.clock.set(new Date(BASE_TIME));
    await env.api().delete(`/school/seats/${s.id}`).set(bearer(adminB)).expect(200);
    expect((await overview(teacherB, c.id).expect(200)).body.resultsShared).toBe(0);
    await env.pg.query("UPDATE school_licences SET status = 'cancelled' WHERE id = $1", [lic]);
  });

  it("a child needs a parent (or the school's statement), never their own say-so", async () => {
    const c = await newClass(teacherA);
    const { s, parent } = await child();
    await joinAll(c.code, s);
    await env.api().post("/me/school-sharing").set(bearer(s)).expect(403); // children cannot agree alone
    await env.api().delete("/me/school-sharing").set(bearer(s)).expect(403);
    // a forged self-consent row would still not count for a minor
    const policy = (await env.pg.query<{ id: string }>("SELECT id FROM policy_versions WHERE kind = 'privacy' LIMIT 1")).rows[0]!.id;
    await env.pg.query("INSERT INTO consents (student_id, purpose, granted_by_type, granted_by_user_id, method, policy_version_id, granted_at) VALUES ($1,'school_data_sharing','self',$1,'in_app',$2,$3)", [s.id, policy, env.clock.now()]);
    const r1 = await env.api().post("/school/seats").set(bearer(adminA)).send({ studentIds: [s.id] }).expect(201);
    expect(r1.body.skipped[0].reason).toBe("consent_required");

    // the parent agrees in the app
    await env.api().post(`/parent/children/${s.id}/school-sharing`).set(bearer(parent)).expect(200);
    await env.api().post("/school/seats").set(bearer(adminA)).send({ studentIds: [s.id] }).expect(201);
    expect((await overview(teacherA, c.id)).body.resultsShared).toBe(1);

    // the parent withdraws: gone
    await env.api().post(`/parent/children/${s.id}/consent/withdraw`).set(bearer(parent)).send({ purpose: "school_data_sharing" }).expect(200);
    expect((await overview(teacherA, c.id)).body.resultsShared).toBe(0);
  });

  it("a school that says it holds guardians' consent can seat a child; the parent can still withdraw it; it is audited", async () => {
    const c = await newClass(teacherA);
    const { s, parent } = await child();
    await joinAll(c.code, s);
    const r = await env.api().post("/school/seats").set(bearer(adminA)).send({ studentIds: [s.id], guardianConsentOnFile: true }).expect(201);
    expect(r.body.assigned).toEqual([s.id]);
    const consent = await env.pg.query<{ granted_by_type: string; method: string; granted_by_school_id: string }>("SELECT granted_by_type, method, granted_by_school_id FROM consents WHERE student_id = $1 AND purpose = 'school_data_sharing'", [s.id]);
    expect(consent.rows[0]).toMatchObject({ granted_by_type: "school", method: "school_bulk_agreement", granted_by_school_id: schoolA });
    expect((await audit("school:seats:assign"))[0]!.after).toMatchObject({ assigned: [s.id], guardianConsentOnFile: true });
    expect((await overview(teacherA, c.id)).body.resultsShared).toBe(1);

    await env.api().post(`/parent/children/${s.id}/consent/withdraw`).set(bearer(parent)).send({ purpose: "school_data_sharing" }).expect(200);
    expect((await overview(teacherA, c.id)).body.resultsShared).toBe(0);
  });

  it("the school's statement is not enough for an adult: they must agree themselves", async () => {
    const s = await adult();
    const r = await env.api().post("/school/seats").set(bearer(adminA)).send({ studentIds: [s.id], guardianConsentOnFile: true }).expect(201);
    expect(r.body.skipped).toEqual([{ studentId: s.id, reason: "consent_required" }]);
  });

  it("a teacher sees only their own class: another teacher's students stay hidden", async () => {
    const mine = await newClass(teacherA);
    const theirs = await newClass(teacherA2, "SS3 Arts");
    const [a, b] = [await adult(), await adult()];
    await joinAll(mine.code, a);
    await joinAll(theirs.code, b);
    await shareAndSeat(adminA, a, b);
    const o = (await overview(teacherA, mine.id)).body;
    expect(o.resultsShared).toBe(1);
    expect(JSON.stringify(o)).not.toContain(b.nickname);
    await env.api().get(`/classes/${mine.id}/students/${b.id}`).set(bearer(teacherA)).expect(404);
    await env.api().get(`/classes/${theirs.id}/overview`).set(bearer(teacherA)).expect(404);
  });

  it("a student who shares with one school is invisible to another school", async () => {
    const c = await newClass(teacherB);
    const s = await adult(schoolA);
    await shareAndSeat(adminA, s);
    // they somehow end up in school B's class record, but are seated and shared with school A only
    await env.pg.query("INSERT INTO class_members (class_id, student_id) VALUES ($1,$2)", [c.id, s.id]);
    expect((await overview(teacherB, c.id)).body.resultsShared).toBe(0);
  });
});

// ------------------------------------------------------------------ the class overview

describe("the class overview", () => {
  it("averages the predicted range, groups students by risk, lists weakest topics and who is inactive", async () => {
    const c = await newClass(teacherA, "Overview class");
    const [strong, weak, idle] = [await adult(), await adult(), await adult()];
    await joinAll(c.code, strong, weak, idle);
    await shareAndSeat(adminA, strong, weak, idle);
    await finishDiagnostic(strong, "correct");
    await finishDiagnostic(weak, 0.3);

    const o = (await overview(teacherA, c.id).expect(200)).body;
    expect(o).toMatchObject({ members: 3, resultsShared: 3, beta: true });
    const grouped = Object.values(o.byRisk as Record<string, { id: string }[]>).flat().map((x) => x.id).sort();
    expect(grouped).toEqual([strong.id, weak.id, idle.id].sort());
    expect(o.byRisk.not_enough_data.map((x: { id: string }) => x.id)).toContain(idle.id);
    expect(o.averagePredicted.students).toBe(2);
    expect(o.averagePredicted.low).toBeLessThanOrEqual(o.averagePredicted.mid);
    expect(o.averagePredicted.mid).toBeLessThanOrEqual(o.averagePredicted.high);

    expect(o.weakestTopics.length).toBeGreaterThan(0);
    expect(o.weakestTopics.length).toBeLessThanOrEqual(5);
    const pct = o.weakestTopics.map((w: { wrongPercent: number }) => w.wrongPercent);
    expect([...pct].sort((a, b) => b - a)).toEqual(pct); // worst first
    expect(o.weakestTopics[0]).toHaveProperty("topic");

    expect(o.inactive.map((x: { id: string }) => x.id)).toEqual([idle.id]);
    env.clock.advance(8 * DAY);
    const later = (await overview(teacherA, c.id)).body;
    expect(later.inactive.map((x: { id: string }) => x.id).sort()).toEqual([strong.id, weak.id, idle.id].sort());
  });

  it("the weak student's predicted range is lower than the strong student's", async () => {
    const c = await newClass(teacherA, "Detail class");
    const [strong, weak] = [await adult(), await adult()];
    await joinAll(c.code, strong, weak);
    await shareAndSeat(adminA, strong, weak);
    await finishDiagnostic(strong, "correct");
    await finishDiagnostic(weak, 0.2);
    const a = (await env.api().get(`/classes/${c.id}/students/${strong.id}`).set(bearer(teacherA)).expect(200)).body;
    const b = (await env.api().get(`/classes/${c.id}/students/${weak.id}`).set(bearer(teacherA)).expect(200)).body;
    expect(a.prediction.mid).toBeGreaterThan(b.prediction.mid);
    expect(a.weakTopics.length).toBeGreaterThanOrEqual(0);
  });
});

// ------------------------------------------------------------------ assignments

describe("assignments", () => {
  const assign = (teacher: Account, classId: string, body: Record<string, unknown> = {}) =>
    env.api().post(`/classes/${classId}/assignments`).set(bearer(teacher)).send({ title: "Algebra drill", subject: "mathematics", count: 10, dueAt: new Date(BASE_TIME.getTime() + 3 * DAY).toISOString(), ...body });

  it("sets the same fixed questions for every student, outside their free practice allowance", async () => {
    const c = await newClass(teacherA, "Assign class");
    const [a, b] = [await adult(), await adult()];
    await joinAll(c.code, a, b);
    const made = await assign(teacherA, c.id).expect(201);
    expect(made.body.questions).toBe(10);

    const list = (await env.api().get("/me/assignments").set(bearer(a)).expect(200)).body.assignments;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ title: "Algebra drill", status: "todo", percent: null, questions: 10 });

    const before = (await env.api().get("/sessions/availability").query({ exam: "UTME" }).set(bearer(a))).body.quota.drillQuestionsRemainingToday;
    const sa = await env.api().post(`/me/assignments/${made.body.id}/start`).set(bearer(a)).expect(201);
    const sb = await env.api().post(`/me/assignments/${made.body.id}/start`).set(bearer(b)).expect(201);
    const qa = sa.body.questions.map((q: { id: string }) => q.id).sort();
    const qb = sb.body.questions.map((q: { id: string }) => q.id).sort();
    expect(qa).toHaveLength(10);
    expect(qa).toEqual(qb);
    const row = await env.pg.query<{ purpose: string; assignment_id: string }>("SELECT purpose, assignment_id FROM exam_sessions WHERE id = $1", [sa.body.session.id]);
    expect(row.rows[0]).toMatchObject({ purpose: "assignment", assignment_id: made.body.id });

    await answerAll(env, a, sa.body.session.id, 0.6);
    await env.api().post(`/sessions/${sa.body.session.id}/submit`).set(bearer(a)).send({}).expect(200);
    const after = (await env.api().get("/sessions/availability").query({ exam: "UTME" }).set(bearer(a))).body.quota.drillQuestionsRemainingToday;
    expect(after).toBe(before); // assigned work does not use up the free daily practice
    const done = (await env.api().get("/me/assignments").set(bearer(a))).body.assignments[0];
    expect(done).toMatchObject({ status: "done", percent: 60 });
  });

  it("the teacher sees completion and scores only for students who share results", async () => {
    const c = await newClass(teacherA, "Privacy assign class");
    const [shared, hidden] = [await adult(), await adult()];
    await joinAll(c.code, shared, hidden);
    await shareAndSeat(adminA, shared);
    const made = await assign(teacherA, c.id).expect(201);
    for (const [s, mode] of [[shared, 0.8], [hidden, 1]] as const) {
      const st = await env.api().post(`/me/assignments/${made.body.id}/start`).set(bearer(s)).expect(201);
      await answerAll(env, s, st.body.session.id, mode);
      await env.api().post(`/sessions/${st.body.session.id}/submit`).set(bearer(s)).send({}).expect(200);
    }
    const a = (await env.api().get(`/classes/${c.id}/assignments`).set(bearer(teacherA)).expect(200)).body.assignments[0];
    expect(a).toMatchObject({ members: 2, resultsShared: 1, completed: 1, averagePercent: 80 });
    expect(a.students).toEqual([{ id: shared.id, nickname: shared.nickname, done: true, percent: 80, late: false }]);
    expect(JSON.stringify(a)).not.toContain(hidden.nickname);
  });

  it("late work is marked late, and a student's best finished attempt counts", async () => {
    const c = await newClass(teacherA, "Late class");
    const s = await adult();
    await joinAll(c.code, s);
    await shareAndSeat(adminA, s);
    const made = await assign(teacherA, c.id).expect(201);
    env.clock.advance(4 * DAY);
    expect((await env.api().get("/me/assignments").set(bearer(s))).body.assignments[0].status).toBe("overdue");
    const st = await env.api().post(`/me/assignments/${made.body.id}/start`).set(bearer(s)).expect(201);
    await answerAll(env, s, st.body.session.id, 0.5);
    await env.api().post(`/sessions/${st.body.session.id}/submit`).set(bearer(s)).send({}).expect(200);
    const a = (await env.api().get(`/classes/${c.id}/assignments`).set(bearer(teacherA))).body.assignments[0];
    expect(a.students[0]).toMatchObject({ done: true, late: true, percent: 50 });
  });

  it("checks the request: due date, subject, enough questions, and who may set work", async () => {
    const c = await newClass(teacherA, "Rules class");
    await assign(teacherA, c.id, { dueAt: new Date(BASE_TIME.getTime() - DAY).toISOString() }).expect(400);
    await assign(teacherA, c.id, { dueAt: new Date(BASE_TIME.getTime() + 200 * DAY).toISOString() }).expect(400);
    await assign(teacherA, c.id, { subject: "not-a-subject" }).expect(400);
    const thin = await assign(teacherA, c.id, { subject: "biology" }).expect(409); // no biology questions in the bank
    expect(thin.body.error).toBe("not_enough_questions");
    await assign(teacherA, c.id, { count: 3 }).expect(400);
    await assign(teacherA2, c.id).expect(404); // not their class
    await assign(adminA, c.id).expect(403); // admins view; teachers set work
    const s = await adult();
    await assign(s, c.id).expect(403);
  });

  it("a student outside the class cannot start the work; a cancelled assignment disappears", async () => {
    const c = await newClass(teacherA, "Cancel class");
    const [member, outsider] = [await adult(), await adult()];
    await joinAll(c.code, member);
    const made = await assign(teacherA, c.id).expect(201);
    await env.api().post(`/me/assignments/${made.body.id}/start`).set(bearer(outsider)).expect(404);
    await env.api().post(`/classes/${c.id}/assignments/${made.body.id}/cancel`).set(bearer(teacherA2)).expect(404);
    await env.api().post(`/classes/${c.id}/assignments/${made.body.id}/cancel`).set(bearer(teacherA)).expect(200);
    expect((await env.api().get("/me/assignments").set(bearer(member))).body.assignments).toEqual([]);
    await env.api().post(`/me/assignments/${made.body.id}/start`).set(bearer(member)).expect(404);
  });
});

// ------------------------------------------------------------------ supervised sittings

describe("supervised class sittings", () => {
  const sit = (teacher: Account, classId: string, body: Record<string, unknown> = {}) => env.api().post(`/classes/${classId}/sittings`).set(bearer(teacher)).send({ kind: "full_mock", windowMinutes: 30, ...body });
  const joinSitting = (s: Account, code: string) => env.api().post("/me/sittings/join").set(bearer(s)).send({ code });

  it("students enter the start code; the sitting is supervised and does not use their free monthly mock", async () => {
    const c = await newClass(teacherA, "Sitting class");
    const s = await adult();
    await joinAll(c.code, s);
    const t = await sit(teacherA, c.id).expect(201);
    expect(t.body.code).toMatch(/^[A-Z2-9]{6}$/);

    const free = (await env.api().get("/sessions/availability").query({ exam: "UTME" }).set(bearer(s))).body.quota.fullMocksRemainingThisMonth;
    expect(free).toBe(1);
    const j = await joinSitting(s, t.body.code).expect(200);
    expect(j.body.resumed).toBe(false);
    const row = await env.pg.query<{ supervised: boolean; class_session_id: string; kind: string }>("SELECT supervised, class_session_id, kind FROM exam_sessions WHERE id = $1", [j.body.sessionId]);
    expect(row.rows[0]).toMatchObject({ supervised: true, class_session_id: t.body.id, kind: "full_mock" });

    // joining again resumes the same paper
    expect((await joinSitting(s, t.body.code).expect(200)).body).toMatchObject({ resumed: true, sessionId: j.body.sessionId });

    await answerAll(env, s, j.body.sessionId, 0.5);
    await env.api().post(`/sessions/${j.body.sessionId}/submit`).set(bearer(s)).send({}).expect(200);
    expect((await joinSitting(s, t.body.code).expect(409)).body.error).toBe("already_taken");

    // the free monthly mock is untouched, and the student can still take their own
    expect((await env.api().get("/sessions/availability").query({ exam: "UTME" }).set(bearer(s))).body.quota.fullMocksRemainingThisMonth).toBe(1);
    const own = await env.api().post("/sessions").set(bearer(s)).send({ kind: "full_mock", exam: "UTME" });
    expect(own.body.error ?? "ok").toBe("ok");
    expect(own.status).toBe(201);
  });

  it("the sitting is time-boxed, can be closed early, and the code is then hidden", async () => {
    const c = await newClass(teacherA, "Timebox class");
    const [a, b, d] = [await adult(), await adult(), await adult()];
    await joinAll(c.code, a, b, d);
    const t = await sit(teacherA, c.id, { kind: "diagnostic", windowMinutes: 10 }).expect(201);
    await joinSitting(a, t.body.code).expect(200);

    env.clock.advance(11 * 60_000);
    expect((await joinSitting(b, t.body.code).expect(409)).body.error).toBe("sitting_closed");

    const t2 = await sit(teacherA, c.id, { kind: "diagnostic" }).expect(201);
    let list = (await env.api().get(`/classes/${c.id}/sittings`).set(bearer(teacherA)).expect(200)).body.sittings;
    expect(list.find((x: { id: string }) => x.id === t2.body.id)).toMatchObject({ open: true, code: t2.body.code });
    await env.api().post(`/classes/${c.id}/sittings/${t2.body.id}/close`).set(bearer(teacherA)).expect(200);
    expect((await joinSitting(d, t2.body.code).expect(409)).body.error).toBe("sitting_closed");
    list = (await env.api().get(`/classes/${c.id}/sittings`).set(bearer(teacherA))).body.sittings;
    expect(list.find((x: { id: string }) => x.id === t2.body.id)).toMatchObject({ open: false, code: null });
  });

  it("only a class member with the right code can join, and only the class's teacher can run one", async () => {
    const c = await newClass(teacherA, "Guard class");
    const [member, outsider] = [await adult(), await adult()];
    await joinAll(c.code, member);
    const t = await sit(teacherA, c.id).expect(201);
    expect((await joinSitting(outsider, t.body.code).expect(400)).body.error).toBe("code_invalid");
    expect((await joinSitting(member, "NOPE99").expect(400)).body.error).toBe("code_invalid");
    await sit(teacherA2, c.id).expect(404);
    await sit(teacherB, c.id).expect(404);
    await env.api().post(`/classes/${c.id}/sittings`).set(bearer(member)).send({ kind: "full_mock" }).expect(403);
    await sit(teacherA, c.id, { windowMinutes: 1 }).expect(400);
  });

  it("the teacher sees how many took it, and scores only for students who share results", async () => {
    const c = await newClass(teacherA, "Results class");
    const [shared, hidden] = [await adult(), await adult()];
    await joinAll(c.code, shared, hidden);
    await shareAndSeat(adminA, shared);
    const t = await sit(teacherA, c.id, { kind: "diagnostic" }).expect(201);
    for (const s of [shared, hidden]) {
      const j = await joinSitting(s, t.body.code).expect(200);
      await answerAll(env, s, j.body.sessionId, "correct");
      await env.api().post(`/sessions/${j.body.sessionId}/submit`).set(bearer(s)).send({}).expect(200);
    }
    const x = (await env.api().get(`/classes/${c.id}/sittings`).set(bearer(teacherA)).expect(200)).body.sittings[0];
    expect(x).toMatchObject({ joined: 2, finished: 2, resultsHidden: 1 });
    expect(x.results).toEqual([{ studentId: shared.id, nickname: shared.nickname, percent: 100 }]);
    expect(JSON.stringify(x)).not.toContain(hidden.nickname);
    // supervised results are marked as such for the predictor
    const r = await env.pg.query<{ supervised: boolean }>("SELECT supervised FROM session_results WHERE student_id = $1", [shared.id]);
    expect(r.rows[0]!.supervised).toBe(true);
  });

  it("clients still cannot make a session supervised themselves", async () => {
    const s = await adult();
    const r = await env.api().post("/sessions").set(bearer(s)).send({ kind: "diagnostic", exam: "UTME", supervised: true, classSessionId: "00000000-0000-4000-8000-000000000000" }).expect(201);
    const row = await env.pg.query<{ supervised: boolean; class_session_id: string | null }>("SELECT supervised, class_session_id FROM exam_sessions WHERE id = $1", [r.body.session.id]);
    expect(row.rows[0]).toEqual({ supervised: false, class_session_id: null });
  });
});

// ------------------------------------------------------------------ school admin

describe("school admin dashboard", () => {
  it("shows every class, seats used and at-risk students", async () => {
    const lic = await licence(schoolB, 5, { pilot: true });
    const c1 = await newClass(teacherB, "B Science");
    const s = await adult(schoolB);
    await joinAll(c1.code, s);
    await shareAndSeat(adminB, s);
    await finishDiagnostic(s, 0.1);
    await env.pg.query("INSERT INTO student_targets (student_id, exam_id, target_score) SELECT $1, id, 380 FROM exams WHERE code = 'UTME' ON CONFLICT DO NOTHING", [s.id]).catch(() => undefined);

    const o = (await env.api().get("/school/overview").set(bearer(adminB)).expect(200)).body;
    expect(o.school.name).toBe("Beta College");
    expect(o.seats.purchased).toBeGreaterThanOrEqual(5);
    expect(o.seats.used).toBeGreaterThanOrEqual(1);
    expect(o.classes.find((c: { name: string }) => c.name === "B Science")).toMatchObject({ members: 1, resultsShared: 1, teacher: "MrBeta" });
    const seats = (await env.api().get("/school/seats").set(bearer(adminB)).expect(200)).body;
    expect(seats.seats.find((x: { studentId: string }) => x.studentId === s.id)).toMatchObject({ resultsShared: true });
    await env.pg.query("UPDATE school_licences SET status = 'cancelled' WHERE id = $1", [lic]);
  });

  it("lists students waiting for a seat, and fills seats only up to what the school bought", async () => {
    const small = await makeSchool("Gamma College");
    await licence(small, 2, { pilot: true });
    const adminG = await makeStaff(env, "school_admin", { schoolId: small, nickname: "GammaAdmin" });
    const teacherG = await makeStaff(env, "teacher", { schoolId: small, nickname: "MrGamma" });
    const c = await newClass(teacherG, "G class");
    const students = [await adult(small), await adult(small), await adult(small)];
    await joinAll(c.code, ...students);
    for (const s of students) await env.api().post("/me/school-sharing").set(bearer(s)).expect(200);

    const waiting = (await env.api().get("/school/seats").set(bearer(adminG)).expect(200)).body.waiting;
    expect(waiting.map((w: { studentId: string }) => w.studentId).sort()).toEqual(students.map((s) => s.id).sort());
    const r = await env.api().post("/school/seats").set(bearer(adminG)).send({ studentIds: students.map((s) => s.id) }).expect(201);
    expect(r.body.assigned).toHaveLength(2);
    expect(r.body.skipped).toEqual([{ studentId: students[2]!.id, reason: "no_seats_left" }]);
    expect(r.body).toMatchObject({ seatsUsed: 2, seatsPurchased: 2 });
    expect((await audit("school:seats:assign"))[0]!.after).toHaveProperty("assigned");

    // releasing a seat frees it
    await env.api().delete(`/school/seats/${students[0]!.id}`).set(bearer(adminG)).expect(200);
    await env.api().delete(`/school/seats/${students[0]!.id}`).set(bearer(adminG)).expect(404);
    const again = await env.api().post("/school/seats").set(bearer(adminG)).send({ studentIds: [students[2]!.id, students[2]!.id] }).expect(201);
    expect(again.body.assigned).toEqual([students[2]!.id]);
  });

  it("explains why a student could not be seated", async () => {
    const s = await adult(schoolA);
    const elsewhere = await adult(schoolB);
    const noSchool = await adult(null);
    await env.api().post("/me/school-sharing").set(bearer(s)).expect(200);
    await env.api().post("/school/seats").set(bearer(adminA)).send({ studentIds: [s.id] }).expect(201);
    const r = await env.api().post("/school/seats").set(bearer(adminA)).send({ studentIds: [s.id, elsewhere.id, noSchool.id, "00000000-0000-4000-8000-000000000000"] }).expect(201);
    expect(r.body.skipped).toEqual(
      expect.arrayContaining([
        { studentId: s.id, reason: "already_seated" },
        { studentId: elsewhere.id, reason: "not_at_school" },
        { studentId: noSchool.id, reason: "not_at_school" },
        { studentId: "00000000-0000-4000-8000-000000000000", reason: "not_found" },
      ]),
    );
  });

  it("a school with no active licence cannot assign seats", async () => {
    const bare = await makeSchool("Delta College");
    const adminD = await makeStaff(env, "school_admin", { schoolId: bare, nickname: "DeltaAdmin" });
    const s = await adult(bare);
    const r = await env.api().post("/school/seats").set(bearer(adminD)).send({ studentIds: [s.id] }).expect(409);
    expect(r.body.error).toBe("no_active_licence");
  });

  it("only school admins use these screens, and each sees only their own school", async () => {
    const s = await adult();
    for (const who of [s, teacherA, platform]) {
      await env.api().get("/school/overview").set(bearer(who)).expect(403);
      await env.api().post("/school/seats").set(bearer(who)).send({ studentIds: [s.id] }).expect(403);
      await env.api().get("/school/reports/term.pdf").set(bearer(who)).expect(403);
      await env.api().post("/school/results").set(bearer(who)).send({ csv: "x" }).expect(403);
    }
    const o = (await env.api().get("/school/overview").set(bearer(adminA)).expect(200)).body;
    expect(o.school.name).toBe("Alpha College");
    expect(JSON.stringify(o)).not.toContain("Beta College");
    // admin B cannot release admin A's seats
    await shareAndSeat(adminA, s);
    await env.api().delete(`/school/seats/${s.id}`).set(bearer(adminB)).expect(404);
  });

  it("produces a termly PDF", async () => {
    const f = await env.api().get("/school/reports/term.pdf").set(bearer(adminA)).buffer(true).parse(binary as never).expect(200);
    expect(f.headers["content-type"]).toContain("application/pdf");
    expect((f.body as Buffer).subarray(0, 4).toString()).toBe("%PDF");
    expect(f.headers["content-disposition"]).toContain("term-report");
  });
});

// ------------------------------------------------------------------ real results upload

describe("uploading real exam results", () => {
  const upload = (admin: Account, csv: string) => env.api().post("/school/results").set(bearer(admin)).send({ csv });
  const rows = async (studentId: string) => (await env.pg.query<{ subject: string | null; score: number | null; grade: string | null; source: string }>("SELECT subject, score, grade, source FROM real_results WHERE student_id = $1 ORDER BY subject NULLS FIRST", [studentId])).rows;

  it("imports valid rows for students who share results, and says why it skipped the rest", async () => {
    const [shared, hidden] = [await adult(), await adult()];
    await shareAndSeat(adminA, shared);
    const csv = [
      "identifier,exam,year,subject,result",
      `${shared.phone},UTME,2026,,312`, // overall UTME score
      `${shared.phone},utme,2026,english,71`, // a subject score
      `${shared.phone},WASSCE,2026,mathematics,B3`, // a WASSCE grade
      `${shared.phone},UTME,2026,,412`, // out of range
      `${shared.phone},WASSCE,2026,mathematics,Z9`, // bad grade
      `${shared.phone},WASSCE,2026,,B3`, // WASSCE needs a subject
      `${shared.phone},GCE,2026,,50`, // unknown exam
      `${shared.phone},UTME,1999,,300`, // bad year
      `${shared.phone},UTME,2026,astrology,50`, // unknown subject
      `${hidden.phone},UTME,2026,,300`, // not sharing with the school
      `08000000000,UTME,2026,,300`, // no such student
      `,UTME,2026,,300`, // blank identifier
    ].join("\n");
    const r = await upload(adminA, csv).expect(200);
    expect(r.body.imported).toBe(3);
    expect(r.body.skipped.map((s: { line: number }) => s.line)).toEqual([5, 6, 7, 8, 9, 10, 11, 12, 13]);
    // the same answer for "not sharing" and "no such student", so account existence is not revealed
    const reasons = Object.fromEntries(r.body.skipped.map((s: { line: number; reason: string }) => [s.line, s.reason]));
    expect(reasons[11]).toBe(reasons[12]);
    expect(await rows(shared.id)).toEqual([
      { subject: null, score: 312, grade: null, source: "school_upload" },
      { subject: "english", score: 71, grade: null, source: "school_upload" },
      { subject: "mathematics", score: null, grade: "B3", source: "school_upload" },
    ]);
    expect(await rows(hidden.id)).toEqual([]);
    expect((await audit("school:results:upload"))[0]!.after).toEqual({ imported: 3, skipped: 9 });
  });

  it("uploading again updates rather than duplicates; identifiers can be an email", async () => {
    const s = await adult();
    await env.pg.query("UPDATE users SET email = $2 WHERE id = $1", [s.id, "pupil@example.com"]);
    await shareAndSeat(adminA, s);
    await upload(adminA, `identifier,exam,year,subject,result\n${s.phone},UTME,2026,,300`).expect(200);
    const r = await upload(adminA, `Identifier, Exam ,YEAR,subject,result\nPUPIL@example.com,UTME,2026,,320`).expect(200);
    expect(r.body.imported).toBe(1);
    expect(await rows(s.id)).toEqual([{ subject: null, score: 320, grade: null, source: "school_upload" }]);
  });

  it("another school's students cannot be uploaded", async () => {
    const s = await adult(schoolA);
    await shareAndSeat(adminA, s);
    const r = await upload(adminB, `identifier,exam,year,subject,result\n${s.phone},UTME,2026,,300`).expect(200);
    expect(r.body.imported).toBe(0);
    expect(await rows(s.id)).toEqual([]);
  });

  it("rejects a file with the wrong header, no rows, or too many rows", async () => {
    expect((await upload(adminA, "phone,exam\n1,2").expect(400)).body.error).toBe("csv_header");
    expect((await upload(adminA, "identifier,exam,year,subject,result").expect(400)).body.error).toBe("csv_empty");
    const many = ["identifier,exam,year,subject,result", ...Array.from({ length: 2001 }, () => "x,UTME,2026,,1")].join("\n");
    expect((await upload(adminA, many).expect(400)).body.error).toBe("too_many_rows");
    await env.api().post("/school/results").set(bearer(adminA)).send({}).expect(400);
  });
});

// ------------------------------------------------------------------ parents

describe("parents: overview and the weekly report", () => {
  const SUNDAY_EVENING = new Date("2026-10-11T17:30:00Z"); // 18:30 Lagos
  const reports = () => env.app.get(ParentReportService);

  it("a linked parent sees an overview of their child; others do not", async () => {
    const { s, parent } = await child(null);
    await finishDiagnostic(s, 0.5);
    const o = (await env.api().get(`/parent/children/${s.id}/overview`).set(bearer(parent)).expect(200)).body;
    expect(o).toMatchObject({ student: { id: s.id, nickname: s.nickname }, exam: "UTME", beta: true });
    expect(o.questions).toBeGreaterThan(0);
    expect(o.tests).toHaveLength(1);
    expect(o.predicted).toBeNull(); // the free plan does not include the predicted score, so neither does this view
    const stranger = await makeParent([]);
    await env.api().get(`/parent/children/${s.id}/overview`).set(bearer(stranger)).expect(403);
    const other = await adult(null);
    await env.api().get(`/parent/children/${other.id}/overview`).set(bearer(parent)).expect(403);
  });

  it("a paid child's overview includes the predicted range", async () => {
    const { s, parent } = await child(null);
    await grantPlan(env, s.id, "season");
    await finishDiagnostic(s, 0.6);
    const o = (await env.api().get(`/parent/children/${s.id}/overview`).set(bearer(parent)).expect(200)).body;
    expect(o.predicted).toMatchObject({ low: expect.any(Number), high: expect.any(Number) });
    expect(o.readiness).toBeTruthy();
  });

  it("sends the weekly report by SMS and email once, tells the child, and lets the parent read it", async () => {
    const { s, parent } = await child(null);
    await grantPlan(env, s.id, "season");
    await finishDiagnostic(s, 0.7);
    await env.pg.query("UPDATE users SET email = 'mum@example.com' WHERE id = $1", [parent.id]);
    env.clock.set(SUNDAY_EVENING);
    const smsBefore = env.sms.sent.length;
    const emailBefore = env.email.sent.length;

    const run = await reports().runDue();
    expect(run).toMatchObject({ week: "2026-10-05" });
    expect(run.sent).toBeGreaterThanOrEqual(1);
    expect(env.sms.sent.slice(smsBefore).find((m) => m.to === e164(parent.phone))?.text).toContain(`${s.nickname} answered`);
    expect(env.email.sent.slice(emailBefore).find((m) => m.to === "mum@example.com")?.subject).toContain(s.nickname);
    expect((await reports().runDue()).sent).toBe(0); // once per parent, child and week

    const list = (await env.api().get("/parent/reports").set(bearer(parent)).expect(200)).body.reports;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ student: s.nickname, weekStart: "2026-10-05", read: false });
    const full = (await env.api().get(`/parent/reports/${list[0].id}`).set(bearer(parent)).expect(200)).body;
    expect(full.report).toMatchObject({ weekStart: "2026-10-05", exam: "UTME", beta: true });
    expect(full.report.questions).toBeGreaterThan(0);
    expect((await env.api().get("/parent/reports").set(bearer(parent))).body.reports[0].read).toBe(true);

    // the child is told, and can see exactly what was sent
    const told = (await env.api().get("/me/parent-reports").set(bearer(s)).expect(200)).body.reports;
    expect(told).toEqual([expect.objectContaining({ weekStart: "2026-10-05", to: parent.nickname, channels: expect.arrayContaining(["in_app", "email", "sms"]) })]);
    expect(await env.pg.query("SELECT 1 FROM parent_reports WHERE student_id = $1 AND student_notified_at IS NOT NULL", [s.id])).toHaveProperty("rows.length", 1);

    // another parent cannot open it
    const stranger = await makeParent([]);
    await env.api().get(`/parent/reports/${list[0].id}`).set(bearer(stranger)).expect(404);
  });

  it("is only sent when the child's plan includes it and the parent-reports consent is in place", async () => {
    const free = await child(null);
    const paidNoConsent = await child(null);
    await grantPlan(env, paidNoConsent.s.id, "season");
    await env.api().post(`/parent/children/${paidNoConsent.s.id}/consent/withdraw`).set(bearer(paidNoConsent.parent)).send({ purpose: "parent_reports" }).expect(200);
    env.clock.set(SUNDAY_EVENING);
    await reports().runDue();
    for (const who of [free, paidNoConsent]) expect((await env.api().get("/parent/reports").set(bearer(who.parent)).expect(200)).body.reports).toEqual([]);

    // once a parent buys the plan, the next week's report goes out
    await grantPlan(env, free.s.id, "weekly");
    expect((await reports().runDue()).sent).toBeGreaterThanOrEqual(1);
    expect((await env.api().get("/parent/reports").set(bearer(free.parent))).body.reports).toHaveLength(1);
  });

  it("does nothing outside the sending window, never in quiet hours", async () => {
    const { s } = await child(null);
    await grantPlan(env, s.id, "season");
    env.clock.set(new Date("2026-10-11T21:30:00Z")); // 22:30 Lagos
    expect(await reports().runDue()).toEqual({ week: null, sent: 0 });
    env.clock.set(new Date("2026-10-07T12:00:00Z")); // Wednesday
    expect(await reports().runDue()).toEqual({ week: null, sent: 0 });
  });

  it("a quiet week still produces a gentle report", async () => {
    const { s, parent } = await child(null);
    await grantPlan(env, s.id, "season");
    env.clock.set(SUNDAY_EVENING);
    await reports().runDue();
    const id = (await env.api().get("/parent/reports").set(bearer(parent))).body.reports[0].id;
    const r = (await env.api().get(`/parent/reports/${id}`).set(bearer(parent))).body.report;
    expect(r).toMatchObject({ questions: 0, accuracyPercent: null, activeDays: 0 });
    const text = env.sms.sent.reverse().find((m) => m.to === e164(parent.phone))?.text ?? "";
    expect(text).toContain("did not practise");
    expect(text).not.toMatch(/fail|lazy|bad/i);
  });
});
