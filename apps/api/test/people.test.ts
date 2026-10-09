import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TestEnv, bearer, createTestEnv, e164, loginWithOtp, makeStaff, registerStudent, uniquePhone } from "./helpers";

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv();
}, 120_000);
afterAll(() => env.close());

async function askForConsent(student: { accessToken: string }, parentPhone = uniquePhone()) {
  env.rates.reset();
  env.clock.advance(61_000);
  const r = await env.api().post("/consent/parent/request").set(bearer(student)).send({ parentPhone });
  return { r, parentPhone };
}

describe("parent consent for under-18 students (NDPA)", () => {
  it("the code goes ONLY to the parent's phone and is never in the response to the student", async () => {
    const kid = await registerStudent(env, { dob: "2011-01-01" });
    const { r, parentPhone } = await askForConsent(kid);
    expect(r.status).toBe(200);
    const text = JSON.stringify(r.body);
    expect(text).not.toMatch(/\b\d{6}\b/);
    const sms = env.sms.sent.filter((s) => s.to === e164(parentPhone));
    expect(sms).toHaveLength(1);
    expect(sms[0]!.text).toContain(kid.nickname);
    expect(sms[0]!.text).toContain(`/consent/${r.body.requestId}`);
    expect(env.sms.sent.some((s) => s.to === e164(kid.phone) && /parent|OK/i.test(s.text))).toBe(false);
  });

  it("the full flow: parent confirms, consent is recorded as the parent's, student becomes active, parent is linked", async () => {
    const kid = await registerStudent(env, { dob: "2011-01-01" });
    const { r, parentPhone } = await askForConsent(kid);
    const id = r.body.requestId;

    const info = await env.api().get(`/consent/${id}`).expect(200);
    expect(info.body.studentNickname).toBe(kid.nickname);
    expect(JSON.stringify(info.body)).not.toContain(kid.phone); // no student contact details on the public page
    expect(info.body.parentPhoneMasked).toMatch(/\*\*\*/);

    const code = env.sms.lastCodeTo(e164(parentPhone));
    const done = await env.api().post(`/consent/${id}/confirm`).send({ otp: code, agree: true, allowParentReports: true }).expect(200);
    expect(done.body.parentSession.accessToken).toBeTruthy();

    const me = await env.api().get("/me").set(bearer(kid)).expect(200);
    expect(me.body.status).toBe("active");

    const consents = await env.pg.query<{ purpose: string; granted_by_type: string; granted_by_user_id: string; method: string; evidence: Record<string, string> }>(
      "SELECT purpose, granted_by_type, granted_by_user_id, method, evidence FROM consents WHERE student_id = $1 ORDER BY purpose",
      [kid.id],
    );
    expect(consents.rows.map((c) => [c.purpose, c.granted_by_type, c.method])).toEqual([
      ["account_processing", "parent", "otp_sms"],
      ["parent_reports", "parent", "otp_sms"],
    ]);
    expect(consents.rows[0]!.granted_by_user_id).not.toBe(kid.id);
    expect(consents.rows[0]!.evidence.parent_phone).toMatch(/\*\*\*/); // masked evidence, not the full number

    const parent = { accessToken: done.body.parentSession.accessToken as string };
    const kids = await env.api().get("/parent/children").set(bearer(parent)).expect(200);
    expect(kids.body).toMatchObject([{ studentId: kid.id, nickname: kid.nickname, status: "active", parentReportsAllowed: true }]);
  });

  it("a wrong code, a used code and a closed request all fail; the student stays pending", async () => {
    const kid = await registerStudent(env, { dob: "2011-01-01" });
    const { r, parentPhone } = await askForConsent(kid);
    const id = r.body.requestId;
    env.rates.reset();
    const wrong = await env.api().post(`/consent/${id}/confirm`).send({ otp: "000000", agree: true });
    expect(wrong.body.error).toBe("otp_invalid");
    const noAgree = await env.api().post(`/consent/${id}/confirm`).send({ otp: env.sms.lastCodeTo(e164(parentPhone)), agree: false });
    expect(noAgree.body.error).toBe("agreement_required");
    expect((await env.api().get("/me").set(bearer(kid))).body.status).toBe("pending_consent");

    await env.api().post(`/consent/${id}/confirm`).send({ otp: env.sms.lastCodeTo(e164(parentPhone)), agree: true }).expect(200);
    const again = await env.api().post(`/consent/${id}/confirm`).send({ otp: env.sms.lastCodeTo(e164(parentPhone)), agree: true });
    expect(again.status).toBe(410);
  });

  it("the student cannot use their own phone as the 'parent'", async () => {
    const kid = await registerStudent(env, { dob: "2011-01-01" });
    const { r } = await askForConsent(kid, kid.phone);
    expect(r.status).toBe(400);
    expect(r.body.error).toBe("parent_phone_same");
  });

  it("a minor's phone number cannot be used to approve (a sibling is not a guardian)", async () => {
    const sibling = await registerStudent(env, { dob: "2012-01-01" });
    const kid = await registerStudent(env, { dob: "2011-01-01" });
    const { r, parentPhone } = await askForConsent(kid, sibling.phone);
    expect(r.status).toBe(200);
    const res = await env.api().post(`/consent/${r.body.requestId}/confirm`).send({ otp: env.sms.lastCodeTo(e164(parentPhone)), agree: true });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("parent_must_be_adult");
    expect((await env.api().get("/me").set(bearer(kid))).body.status).toBe("pending_consent");
  });

  it("requests expire after 72 hours; a new code can be requested while the request is open", async () => {
    const kid = await registerStudent(env, { dob: "2011-01-01" });
    const { r, parentPhone } = await askForConsent(kid);
    env.rates.reset();
    env.clock.advance(61_000);
    await env.api().post(`/consent/${r.body.requestId}/resend`).expect(200);
    const fresh = env.sms.lastCodeTo(e164(parentPhone));
    env.clock.advance(73 * 3_600_000);
    const late = await env.api().post(`/consent/${r.body.requestId}/confirm`).send({ otp: fresh, agree: true });
    expect(late.status).toBe(410);
  });

  it("an adult student cannot use the parent-consent route", async () => {
    const adult = await registerStudent(env, { dob: "2000-01-01" });
    const { r } = await askForConsent(adult);
    expect(r.body.error).toBe("consent_not_needed");
  });

  it("withdrawing consent puts a minor back into pending_consent; the parent can re-grant in the app", async () => {
    const kid = await registerStudent(env, { dob: "2011-01-01" });
    const { r, parentPhone } = await askForConsent(kid);
    const done = await env.api().post(`/consent/${r.body.requestId}/confirm`).send({ otp: env.sms.lastCodeTo(e164(parentPhone)), agree: true, allowParentReports: false }).expect(200);
    const parent = { accessToken: done.body.parentSession.accessToken as string };

    await env.api().post(`/parent/children/${kid.id}/consent/withdraw`).set(bearer(parent)).send({ purpose: "account_processing" }).expect(200);
    expect((await env.api().get("/me").set(bearer(kid))).body.status).toBe("pending_consent");

    await env.api().post(`/parent/children/${kid.id}/consent`).set(bearer(parent)).send({ allowParentReports: true }).expect(200);
    expect((await env.api().get("/me").set(bearer(kid))).body.status).toBe("active");
    const log = await env.pg.query<{ method: string }>("SELECT method FROM consents WHERE student_id = $1 AND withdrawn_at IS NULL AND purpose = 'account_processing'", [kid.id]);
    expect(log.rows.map((x) => x.method)).toEqual(["in_app_parent_account"]);
  });

  it("a parent cannot manage children they are not linked to", async () => {
    const kidA = await registerStudent(env, { dob: "2011-01-01" });
    const kidB = await registerStudent(env, { dob: "2011-01-01" });
    const { r, parentPhone } = await askForConsent(kidA);
    const done = await env.api().post(`/consent/${r.body.requestId}/confirm`).send({ otp: env.sms.lastCodeTo(e164(parentPhone)), agree: true }).expect(200);
    const parent = { accessToken: done.body.parentSession.accessToken as string };
    await env.api().post(`/parent/children/${kidB.id}/consent`).set(bearer(parent)).send({}).expect(403);
    await env.api().post(`/parent/children/${kidB.id}/consent/withdraw`).set(bearer(parent)).send({ purpose: "account_processing" }).expect(403);
  });
});

describe("parent accounts and invite-code linking", () => {
  it("a parent signs up with their phone and links a child with the child's code", async () => {
    const kid = await registerStudent(env, { dob: "2000-01-01" });
    const invite = await env.api().post("/me/parent-invite").set(bearer(kid)).expect(201);
    expect(invite.body.code).toMatch(/^[A-Z2-9]{8}$/);

    env.rates.reset();
    const phone = uniquePhone();
    await env.api().post("/auth/otp/request").send({ phone, purpose: "signup" }).expect(200);
    const reg = await env.api().post("/auth/register/parent").send({ phone, otp: env.sms.lastCodeTo(e164(phone)), acceptTerms: true }).expect(201);
    const parent = { accessToken: reg.body.session.accessToken as string };

    const link = await env.api().post("/parent/link").set(bearer(parent)).send({ code: invite.body.code.toLowerCase() }).expect(200);
    expect(link.body.studentId).toBe(kid.id);
    const kids = await env.api().get("/parent/children").set(bearer(parent)).expect(200);
    expect(kids.body[0]).toMatchObject({ studentId: kid.id, linkedBy: "invite_code" });
    // Linking by code is NOT consent: it does not change a minor's status by itself.
  });

  it("linking by code does not grant consent for a minor, and codes expire / have limited uses", async () => {
    const kid = await registerStudent(env, { dob: "2011-01-01" });
    const invite = await env.api().post("/me/parent-invite").set(bearer(kid)).expect(201);
    const mk = async () => {
      env.rates.reset();
      env.clock.advance(61_000);
      const phone = uniquePhone();
      await env.api().post("/auth/otp/request").send({ phone, purpose: "signup" }).expect(200);
      const reg = await env.api().post("/auth/register/parent").send({ phone, otp: env.sms.lastCodeTo(e164(phone)), acceptTerms: true }).expect(201);
      return { accessToken: reg.body.session.accessToken as string };
    };
    const p1 = await mk();
    await env.api().post("/parent/link").set(bearer(p1)).send({ code: invite.body.code }).expect(200);
    expect((await env.api().get("/me").set(bearer(kid))).body.status).toBe("pending_consent");
    const p2 = await mk();
    await env.api().post("/parent/link").set(bearer(p2)).send({ code: invite.body.code }).expect(200);
    const p3 = await mk();
    await env.api().post("/parent/link").set(bearer(p3)).send({ code: invite.body.code }).expect(400); // 2 uses only
    const p4 = await mk();
    env.clock.advance(8 * 86_400_000);
    const fresh = await env.api().post("/me/parent-invite").set(bearer(kid)).expect(201);
    env.clock.advance(8 * 86_400_000);
    await env.api().post("/parent/link").set(bearer(p4)).send({ code: fresh.body.code }).expect(400); // expired
  });
});

describe("schools, teachers and school admins", () => {
  it("school search is public, only shows active listed schools, and needs 2+ characters", async () => {
    const admin = await makeStaff(env, "platform_admin");
    await env.api().post("/admin/schools").set(bearer(admin)).send({ name: "Bright Future College", state: "Oyo", lga: "Ibadan North" }).expect(201);
    await env.api().post("/admin/schools").set(bearer(admin)).send({ name: "Brightside Secret School", listed: false }).expect(201);
    await env.pg.query("INSERT INTO schools (name, status) VALUES ('Bright Pending School','pending')");
    const found = await env.api().get("/schools").query({ q: "bright" }).expect(200);
    expect(found.body.map((s: { name: string }) => s.name)).toEqual(["Bright Future College"]);
    expect((await env.api().get("/schools").query({ q: "b" }).expect(200)).body).toEqual([]);
    expect((await env.api().get("/schools").query({ q: "%" }).expect(200)).body).toEqual([]); // wildcard is escaped
  });

  it("a teacher signs up unverified; only that school's admin (or us) can verify; it is audited", async () => {
    const admin = await makeStaff(env, "platform_admin");
    const s1 = (await env.api().post("/admin/schools").set(bearer(admin)).send({ name: "Alpha Grammar School" }).expect(201)).body.id as string;
    const s2 = (await env.api().post("/admin/schools").set(bearer(admin)).send({ name: "Omega Grammar School" }).expect(201)).body.id as string;

    const adminPhone = uniquePhone();
    const sa = await env.api().post(`/admin/schools/${s1}/admins`).set(bearer(admin)).send({ nickname: "AlphaAdmin", phone: adminPhone }).expect(201);
    const otherPhone = uniquePhone();
    await env.api().post(`/admin/schools/${s2}/admins`).set(bearer(admin)).send({ nickname: "OmegaAdmin", phone: otherPhone }).expect(201);
    const alphaAdmin = await loginWithOtp(env, adminPhone, sa.body.id);
    const omegaAdmin = await loginWithOtp(env, otherPhone);

    env.rates.reset();
    const tPhone = uniquePhone();
    await env.api().post("/auth/otp/request").send({ phone: tPhone, purpose: "signup" }).expect(200);
    const reg = await env.api().post("/auth/register/teacher").send({ phone: tPhone, otp: env.sms.lastCodeTo(e164(tPhone)), nickname: "MrAdeyemi", schoolId: s1, acceptTerms: true }).expect(201);
    expect(reg.body.verification).toBe("pending");
    const teacher = { accessToken: reg.body.session.accessToken as string, id: reg.body.userId as string };

    // unverified teacher has NO teacher powers and cannot verify themselves
    await env.api().get(`/schools/${s1}/teachers/pending`).set(bearer(teacher)).expect(403);
    const me = await env.api().get("/me").set(bearer(teacher)).expect(200);
    expect(me.body.roles).toEqual([{ role: "teacher", schoolId: s1, verified: false }]);

    // another school's admin cannot see or decide
    await env.api().get(`/schools/${s1}/teachers/pending`).set(bearer(omegaAdmin)).expect(403);
    await env.api().post(`/schools/${s1}/teachers/${teacher.id}/decision`).set(bearer(omegaAdmin)).send({ approve: true }).expect(403);

    const pending = await env.api().get(`/schools/${s1}/teachers/pending`).set(bearer(alphaAdmin)).expect(200);
    expect(pending.body.map((p: { user_id: string }) => p.user_id)).toEqual([teacher.id]);
    await env.api().post(`/schools/${s1}/teachers/${teacher.id}/decision`).set(bearer(alphaAdmin)).send({ approve: true }).expect(200);
    await env.api().post(`/schools/${s1}/teachers/${teacher.id}/decision`).set(bearer(alphaAdmin)).send({ approve: true }).expect(409);

    const after = await env.api().get("/me").set(bearer(teacher)).expect(200);
    expect(after.body.roles[0].verified).toBe(true);

    const audit = await env.pg.query<{ permission: string; actor_role: string; target_type: string }>("SELECT permission, actor_role, target_type FROM audit_log WHERE permission = 'school:teachers:verify'");
    expect(audit.rows).toEqual([{ permission: "school:teachers:verify", actor_role: "school_admin", target_type: "teacher_verification" }]);
  });

  it("school and school-admin creation are audited without secrets", async () => {
    const admin = await makeStaff(env, "platform_admin");
    const created = await env.api().post("/admin/schools").set(bearer(admin)).send({ name: "Audit Trail Academy" }).expect(201);
    await env.api().post(`/admin/schools/${created.body.id}/admins`).set(bearer(admin)).send({ nickname: "AuditAdmin", email: "audit-admin@example.com" }).expect(201);
    const rows = await env.pg.query<{ permission: string; target_type: string; after: Record<string, unknown> }>(
      "SELECT permission, target_type, after FROM audit_log WHERE permission = 'admin:schools:manage' AND (after->>'name' = 'Audit Trail Academy' OR after->>'nickname' = 'AuditAdmin') ORDER BY id",
    );
    expect(rows.rows.map((r) => r.target_type)).toEqual(["school", "user"]);
  });

  it("licence requests are public, validated, and need a way to reach the school", async () => {
    env.rates.reset();
    await env.api().post("/schools/licence-requests").send({ schoolName: "Hope Academy", contactName: "Mrs Eze" }).expect(400);
    const ok = await env.api().post("/schools/licence-requests").send({ schoolName: "Hope Academy", contactName: "Mrs Eze", phone: "08031230000", estimatedStudents: 120 });
    expect(ok.status).toBe(201);
    const row = await env.pg.query<{ contact_phone: string; status: string }>("SELECT contact_phone, status FROM school_licence_requests WHERE school_name = 'Hope Academy'");
    expect(row.rows[0]).toEqual({ contact_phone: "+2348031230000", status: "new" });
  });
});

describe("onboarding profile and exam choices", () => {
  it("lists active exams as configuration, without internal CONFIRM notes", async () => {
    const r = await env.api().get("/exams").expect(200);
    expect(r.body.map((e: { exam: string }) => e.exam).sort()).toEqual(["UTME", "WASSCE"]); // NECO / Post-UTME are config only in R1
    expect(JSON.stringify(r.body)).not.toMatch(/confirm|CONFIRM/);
    const utme = r.body.find((e: { exam: string }) => e.exam === "UTME");
    expect(utme.requiredSubjects).toEqual(["english"]);
  });

  it("saves the profile and validates school, free text and ranges", async () => {
    const s = await registerStudent(env, { dob: "2000-01-01" });
    const admin = await makeStaff(env, "platform_admin");
    const school = (await env.api().post("/admin/schools").set(bearer(admin)).send({ name: "Profile Test College" }).expect(201)).body.id as string;
    await env.api().put("/me/profile").set(bearer(s)).send({ classLevel: "SS3", schoolId: school, dailyMinutes: 45, notifyTime: "17:30", targetScore: 280 }).expect(200);
    const me = await env.api().get("/me").set(bearer(s)).expect(200);
    expect(me.body.profile).toMatchObject({ classLevel: "SS3", schoolId: school, dailyMinutes: 45, notifyTime: "17:30", targetScore: 280 });

    expect((await env.api().put("/me/profile").set(bearer(s)).send({ dailyMinutes: 2 })).status).toBe(400);
    expect((await env.api().put("/me/profile").set(bearer(s)).send({ notifyTime: "25:00" })).status).toBe(400);
    expect((await env.api().put("/me/profile").set(bearer(s)).send({ schoolId: "00000000-0000-4000-8000-000000000000" })).status).toBe(400);
    const phoneInName = await env.api().put("/me/profile").set(bearer(s)).send({ schoolId: null, schoolNameFreeText: "call 08031234567" });
    expect(phoneInName.status).toBe(400);
    await env.api().put("/me/profile").set(bearer(s)).send({ schoolId: null, schoolNameFreeText: "Small Hill School" }).expect(200);
    expect((await env.api().get("/me").set(bearer(s))).body.profile).toMatchObject({ schoolId: null, schoolNameFreeText: "Small Hill School" });
  });

  it("validates subject choices against the exam configuration", async () => {
    const s = await registerStudent(env, { dob: "2000-01-01" });
    const bad = await env.api().put("/me/exams").set(bearer(s)).send({ exams: [{ exam: "UTME", subjects: ["mathematics", "physics", "chemistry", "biology"] }] });
    expect(bad.status).toBe(400); // English is required for UTME
    const necoOff = await env.api().put("/me/exams").set(bearer(s)).send({ exams: [{ exam: "NECO", subjects: ["english"] }] });
    expect(necoOff.status).toBe(404); // not active in R1
    const ok = await env.api().put("/me/exams").set(bearer(s)).send({ exams: [{ exam: "UTME", subjects: ["english", "mathematics", "physics", "chemistry"], primary: true }, { exam: "WASSCE", subjects: ["english", "mathematics"] }] });
    expect(ok.status).toBe(200);
    expect(ok.body.map((e: { exam: string; primary: boolean }) => [e.exam, e.primary])).toEqual([["UTME", true], ["WASSCE", false]]);
    const replaced = await env.api().put("/me/exams").set(bearer(s)).send({ exams: [{ exam: "WASSCE", subjects: ["english", "mathematics"] }] }).expect(200);
    expect(replaced.body).toHaveLength(1);
  });
});
