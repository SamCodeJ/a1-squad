import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Account, TestEnv, answerAll, bearer, createTestEnv, e164, grantPlan, loginWithOtp, makeStaff, registerStudent, seedBank, uniquePhone } from "./helpers";

vi.setConfig({ testTimeout: 90_000 });
const BASE_TIME = new Date("2026-10-09T09:00:00Z");
const DAY = 86_400_000;
const examsBody = { exams: [{ exam: "UTME", subjects: ["english", "mathematics", "physics", "chemistry"], primary: true }] };

let env: TestEnv;
let admin: Account;
let n = 0;

beforeAll(async () => {
  env = await createTestEnv();
  await seedBank(env, { english: 80, mathematics: 60, physics: 60, chemistry: 60 });
  admin = await makeStaff(env, "platform_admin", { nickname: "ResultsAdmin" });
}, 240_000);
afterAll(() => env.close());
beforeEach(() => {
  env.rates.reset();
  env.clock.set(new Date(BASE_TIME));
});

// ------------------------------------------------------------------ helpers

/** A tiny file that really starts like a JPEG. */
const jpeg = (extra = 300) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]), Buffer.alloc(extra, 7)]);
const png = () => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(300, 1)]);
const slip = (b = jpeg(), contentType = "image/jpeg") => ({ contentType, dataBase64: b.toString("base64") });

async function student(o: { dob?: string } = {}): Promise<Account & { status: string }> {
  const s = await registerStudent(env, { dob: o.dob ?? "2000-01-01", nickname: `Res${++n}${Math.random().toString(36).slice(2, 6)}` });
  await env.api().put("/me/exams").set(bearer(s)).send(examsBody).expect(200);
  if (s.status === "active") await grantPlan(env, s.id);
  return s;
}
/** A finished diagnostic and a stored prediction, at the current time. */
async function withPrediction(s: Account) {
  const r = await env.api().post("/sessions").set(bearer(s)).send({ kind: "diagnostic", exam: "UTME" }).expect(201);
  await answerAll(env, s, r.body.session.id, 0.6);
  await env.api().post(`/sessions/${r.body.session.id}/submit`).set(bearer(s)).send({}).expect(200);
  return (await env.api().get("/reports/prediction").query({ exam: "UTME" }).set(bearer(s)).expect(200)).body.prediction as { low: number; mid: number; high: number };
}
const setDates = (examDate: string | null, resultsReleasedOn?: string | null) =>
  env.api().put("/admin/exam-date").set(bearer(admin)).send({ exam: "UTME", date: examDate, resultsReleasedOn }).expect(200);
const send = (s: Account, body: Record<string, unknown> = {}) =>
  (env.rates.reset(), env.api()).post("/me/real-results").set(bearer(s)).send({ exam: "UTME", overallScore: 250, consentConfirmed: true, slip: slip(), ...body });
const sub = async (id: string) => (await env.pg.query<Record<string, unknown>>("SELECT * FROM result_submissions WHERE student_id = $1 ORDER BY submitted_at DESC", [id])).rows[0]!;
async function makeParent(child: Account): Promise<Account> {
  const phone = uniquePhone();
  const nickname = `Parent${Math.random().toString(36).slice(2, 8)}`;
  const u = await env.pg.query<{ id: string }>("INSERT INTO users (phone, nickname, status) VALUES ($1,$2,'active') RETURNING id", [e164(phone), nickname]);
  await env.pg.query("INSERT INTO user_roles (user_id, role, verified_at) VALUES ($1,'parent', now())", [u.rows[0]!.id]);
  await env.pg.query("INSERT INTO parent_links (parent_id, student_id, status, method) VALUES ($1,$2,'active','invite_code')", [u.rows[0]!.id, child.id]);
  return loginWithOtp(env, phone, u.rows[0]!.id, nickname);
}
/** Exam on 12 Oct, results out on 20 Oct, and the clock set to 21 Oct. */
async function resultsAreOut() {
  await setDates("2026-10-12", "2026-10-20");
  env.clock.set(new Date("2026-10-21T09:00:00Z"));
}

// ------------------------------------------------------------------ when it is allowed

describe("when a student can send a real result", () => {
  it("not before the admin says results are out", async () => {
    const s = await student();
    await setDates("2026-10-12", null);
    const st = (await env.api().get("/me/real-results").set(bearer(s)).expect(200)).body;
    expect(st.exams[0]).toMatchObject({ exam: "UTME", resultsReleasedOn: null, open: false, canSubmit: false, submission: null, reward: { days: 7, sameForEveryone: true } });
    expect((await send(s).expect(409)).body.error).toBe("results_not_released");

    await setDates("2026-10-12", "2026-10-20"); // announced, but still in the future
    expect((await send(s).expect(409)).body.error).toBe("results_not_released");
    expect((await env.api().get("/me/real-results").set(bearer(s))).body.exams[0]).toMatchObject({ resultsReleasedOn: "2026-10-20", open: false, canSubmit: false });

    env.clock.set(new Date("2026-10-20T08:00:00Z"));
    expect((await env.api().get("/me/real-results").set(bearer(s))).body.exams[0]).toMatchObject({ open: true, canSubmit: true });
  });

  it("only for an exam the student was preparing for, and only by signed-in students", async () => {
    const s = await student();
    await resultsAreOut();
    expect((await send(s, { exam: "WASSCE", overallScore: null, subjects: [{ subject: "english", grade: "B2" }] }).expect(400)).body.error).toBe("not_preparing_for_exam");
    await send(s).expect(201);
    await env.api().post("/me/real-results").send({ exam: "UTME", overallScore: 250, consentConfirmed: true, slip: slip() }).expect(401);
    await env.api().get("/me/real-results").expect(401);
  });
});

// ------------------------------------------------------------------ what is accepted

describe("what a submission must contain", () => {
  it("needs the consent tick, a score, and a real picture", async () => {
    const s = await student();
    await resultsAreOut();
    expect((await send(s, { consentConfirmed: false }).expect(400)).body.error).toBe("consent_confirmation_required");
    expect((await send(s, { overallScore: null }).expect(400)).body.error).toBe("result_required");
    await send(s, { overallScore: 401 }).expect(400);
    await send(s, { overallScore: -1 }).expect(400);
    await send(s, { slip: undefined }).expect(400);

    // a file whose bytes do not match what it says it is
    expect((await send(s, { slip: slip(jpeg(), "image/png") }).expect(400)).body.error).toBe("slip_type");
    expect((await send(s, { slip: slip(Buffer.from("<html>not a picture</html>".repeat(10)), "image/jpeg") }).expect(400)).body.error).toBe("slip_type");
    // too big
    expect((await send(s, { slip: slip(jpeg(3_100_000)) }).expect(400)).body.error).toBe("slip_size");
    // nothing was stored by any of those
    expect((await env.pg.query("SELECT 1 FROM result_submissions WHERE student_id = $1", [s.id])).rows).toHaveLength(0);
    expect((await env.pg.query("SELECT 1 FROM consents WHERE student_id = $1 AND purpose = 'results_sharing'", [s.id])).rows).toHaveLength(0);

    await send(s, { slip: slip(png(), "image/png") }).expect(201);
  });

  it("is rate limited, because each try is a large upload", async () => {
    const s = await student();
    await resultsAreOut();
    env.rates.reset();
    for (let i = 0; i < 6; i++) await env.api().post("/me/real-results").set(bearer(s)).send({ exam: "UTME", overallScore: 250, consentConfirmed: false, slip: slip() }).expect(400);
    await env.api().post("/me/real-results").set(bearer(s)).send({ exam: "UTME", overallScore: 250, consentConfirmed: true, slip: slip() }).expect(429);
  });

  it("takes an overall score for UTME and a grade only for WASSCE and NECO", async () => {
    const s = await student();
    await resultsAreOut();
    expect((await send(s, { subjects: [{ subject: "english", grade: "B2" }] }).expect(400)).body.error).toBe("grade_not_for_exam");
    expect((await send(s, { subjects: [{ subject: "klingon", score: 50 }] }).expect(400)).body.error).toBe("subject_invalid");
    expect((await send(s, { subjects: [{ subject: "english", score: 50 }, { subject: "english", score: 60 }] }).expect(400)).body.error).toBe("subject_repeated");
    expect((await send(s, { subjects: [{ subject: "english" }] }).expect(400)).body.error).toBe("subject_empty");
    await send(s, { subjects: [{ subject: "english", score: 150 }] }).expect(400);
    await send(s, { overallScore: 262, subjects: [{ subject: "english", score: 71 }, { subject: "mathematics", score: 64 }] }).expect(201);
  });

  it("is one live submission per exam, and a rejected one can be redone", async () => {
    const s = await student();
    await resultsAreOut();
    const first = await send(s).expect(201);
    expect(first.body).toMatchObject({ status: "pending" });
    expect((await send(s).expect(409)).body.error).toBe("already_submitted");
    const st = (await env.api().get("/me/real-results").set(bearer(s))).body.exams[0];
    expect(st).toMatchObject({ canSubmit: false, submission: { status: "pending", overallScore: 250 } });

    await env.api().post(`/admin/real-results/${first.body.id}/decision`).set(bearer(admin)).send({ decision: "reject", note: "The picture is too dark to read." }).expect(200);
    const after = (await env.api().get("/me/real-results").set(bearer(s))).body.exams[0];
    expect(after).toMatchObject({ canSubmit: true, submission: null });
    expect(after.rejected[0]).toMatchObject({ status: "rejected", note: "The picture is too dark to read." });
    await send(s, { overallScore: 255 }).expect(201);
  });
});

// ------------------------------------------------------------------ consent

describe("consent to share the real result", () => {
  it("an adult can agree early, withdraw, or agree by ticking at submission", async () => {
    const early = await student();
    const late = await student();
    await resultsAreOut();
    expect((await env.api().get("/me/real-results").set(bearer(early))).body.consent).toBe(false);
    await env.api().put("/me/results-consent").set(bearer(early)).expect(200);
    await env.api().put("/me/results-consent").set(bearer(early)).expect(200); // again: still one consent
    expect((await env.pg.query("SELECT 1 FROM consents WHERE student_id = $1 AND purpose = 'results_sharing' AND withdrawn_at IS NULL", [early.id])).rows).toHaveLength(1);
    expect((await env.api().get("/me/real-results").set(bearer(early))).body.consent).toBe(true);

    await env.api().delete("/me/results-consent").set(bearer(early)).expect(200);
    expect((await env.api().get("/me/real-results").set(bearer(early))).body.consent).toBe(false);

    // ticking at submission records the consent too, and links it to the submission
    await send(late).expect(201);
    const consent = await env.pg.query<{ id: string; granted_by_type: string }>("SELECT id, granted_by_type FROM consents WHERE student_id = $1 AND purpose = 'results_sharing'", [late.id]);
    expect(consent.rows).toHaveLength(1);
    expect(consent.rows[0]!.granted_by_type).toBe("self");
    expect((await sub(late.id)).consent_id).toBe(consent.rows[0]!.id);
    expect((await sub(late.id)).consent_confirmed_at).toBeTruthy();
  });

  it("a child needs a parent to agree first, and a child cannot agree for themselves", async () => {
    const child = await student({ dob: "2013-06-01" });
    const parent = await makeParent(child);
    await env.api().post(`/parent/children/${child.id}/consent`).set(bearer(parent)).send({}).expect(200); // the account itself
    await resultsAreOut();

    await env.api().put("/me/results-consent").set(bearer(child)).expect(403);
    expect((await send(child).expect(403)).body.message).toMatch(/parent/i);

    const stranger = await makeParent(await student());
    await env.api().post(`/parent/children/${child.id}/results-consent`).set(bearer(stranger)).expect(403); // not their child
    await env.api().post(`/parent/children/${child.id}/results-consent`).set(bearer(parent)).expect(200);
    const consent = await env.pg.query<{ granted_by_type: string; granted_by_user_id: string }>("SELECT granted_by_type, granted_by_user_id FROM consents WHERE student_id = $1 AND purpose = 'results_sharing'", [child.id]);
    expect(consent.rows).toEqual([{ granted_by_type: "parent", granted_by_user_id: parent.id }]);
    await send(child).expect(201);

    // the parent can take it back
    await env.api().post(`/parent/children/${child.id}/results-consent/withdraw`).set(bearer(parent)).expect(200);
    expect((await env.api().get("/me/real-results").set(bearer(child))).body.consent).toBe(false);
  });

  it("a child whose account is not yet confirmed cannot send anything", async () => {
    const child = await student({ dob: "2013-06-01" });
    expect(child.status).toBe("pending_consent");
    await resultsAreOut();
    await send(child).expect(403);
  });
});

// ------------------------------------------------------------------ keeping the prediction beside the result

describe("the predicted range is stored with the real result", () => {
  it("uses the last prediction made before the exam, not one made after it", async () => {
    const s = await student();
    const p = await withPrediction(s); // 9 Oct, before the exam
    expect(p.mid).toBeGreaterThan(0);
    await setDates("2026-10-12", "2026-10-20");
    // a forecast produced AFTER the exam must not be the one compared with the real result
    const edition = (await env.pg.query<{ id: string }>("SELECT exam_edition_id AS id FROM student_exams WHERE student_id = $1", [s.id])).rows[0]!.id;
    await env.pg.query(
      "INSERT INTO predictions (student_id, exam_edition_id, created_at, basis, low, mid, high, detail, based_on) VALUES ($1,$2,'2026-10-15T10:00:00Z','diagnostic',390,395,400,'{}'::jsonb,'{}')",
      [s.id, edition],
    );
    env.clock.set(new Date("2026-10-21T09:00:00Z"));

    await send(s, { overallScore: 270 }).expect(201);
    const row = await sub(s.id);
    expect(Number(row.predicted_low)).toBe(p.low);
    expect(Number(row.predicted_mid)).toBe(p.mid);
    expect(Number(row.predicted_high)).toBe(p.high);
    expect(row.prediction_id).toBeTruthy();
    expect(new Date(row.prediction_at as string).toISOString()).toBe(BASE_TIME.toISOString());
  });

  it("is simply empty when the student never had a prediction", async () => {
    const s = await student();
    await resultsAreOut();
    await send(s).expect(201);
    expect(await sub(s.id)).toMatchObject({ predicted_low: null, predicted_mid: null, prediction_id: null });
  });
});

// ------------------------------------------------------------------ the admin queue

describe("the verification queue", () => {
  it("is for staff only", async () => {
    const s = await student();
    await resultsAreOut();
    const r = await send(s).expect(201);
    await env.api().get("/admin/real-results").set(bearer(s)).expect(403);
    await env.api().get("/admin/real-results").expect(401);
    await env.api().get(`/admin/real-results/${r.body.id}/slip`).set(bearer(s)).expect(403);
    await env.api().post(`/admin/real-results/${r.body.id}/decision`).set(bearer(s)).send({ decision: "verify" }).expect(403);
    const reviewer = await makeStaff(env, "content_reviewer");
    await env.api().get("/admin/real-results").set(bearer(reviewer)).expect(403);
  });

  it("lists pending results with the slip, and every look at the slip is audited", async () => {
    const s = await student();
    await withPrediction(s);
    await resultsAreOut();
    const r = await send(s, { overallScore: 233 }).expect(201);
    const q = (await env.api().get("/admin/real-results").set(bearer(admin)).expect(200)).body.items as { id: string; nickname: string; hasSlip: boolean; overallScore: number; predicted: { mid: number } | null }[];
    const item = q.find((i) => i.id === r.body.id)!;
    expect(item).toMatchObject({ nickname: s.nickname, hasSlip: true, overallScore: 233 });
    expect(item.predicted).not.toBeNull();

    const before = Number((await env.pg.query<{ n: string }>("SELECT count(*)::text AS n FROM audit_log WHERE target_id = $1", [r.body.id])).rows[0]!.n);
    const file = await env.api().get(`/admin/real-results/${r.body.id}/slip`).set(bearer(admin)).expect(200);
    expect(file.headers["content-type"]).toBe("image/jpeg");
    expect(Buffer.from(file.body as Buffer).subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))).toBe(true);
    expect(file.headers["cache-control"]).toBe("no-store");
    const after = Number((await env.pg.query<{ n: string }>("SELECT count(*)::text AS n FROM audit_log WHERE target_id = $1", [r.body.id])).rows[0]!.n);
    expect(after).toBe(before + 1);
  });

  it("verifying stores the real result, rewards the student and deletes the picture", async () => {
    const s = await student();
    const p = await withPrediction(s);
    await resultsAreOut();
    const r = await send(s, { overallScore: Math.round(p.mid) + 1 }).expect(201);

    await env.api().post(`/admin/real-results/${r.body.id}/decision`).set(bearer(admin)).send({ decision: "maybe" }).expect(400);
    const done = await env.api().post(`/admin/real-results/${r.body.id}/decision`).set(bearer(admin)).send({ decision: "verify", overallScore: Math.round(p.mid) }).expect(200); // corrected to match the slip
    expect(done.body).toMatchObject({ status: "verified", rewardDays: 7 });

    const real = await env.pg.query<{ subject: string | null; score: number; source: string; submission_id: string }>("SELECT subject, score, source, submission_id FROM real_results WHERE student_id = $1", [s.id]);
    expect(real.rows).toEqual([{ subject: null, score: Math.round(p.mid), source: "self_reported", submission_id: r.body.id }]);
    const reward = await env.pg.query<{ starts_at: Date; expires_at: Date; source: string }>("SELECT starts_at, expires_at, source FROM subscriptions WHERE user_id = $1 AND source_ref = $2", [s.id, `real_result:${r.body.id}`]);
    expect(reward.rows).toHaveLength(1);
    expect(reward.rows[0]!.expires_at.getTime() - reward.rows[0]!.starts_at.getTime()).toBe(7 * DAY);
    expect((await env.pg.query("SELECT 1 FROM result_slips WHERE submission_id = $1", [r.body.id])).rows).toHaveLength(0);
    await env.api().get(`/admin/real-results/${r.body.id}/slip`).set(bearer(admin)).expect(404);
    expect((await env.pg.query("SELECT 1 FROM audit_log WHERE target_id = $1 AND permission = 'admin:moderation:act'", [r.body.id])).rows.length).toBeGreaterThan(0);

    // the student sees it, with the prediction beside it
    const view = (await env.api().get("/me/real-results").set(bearer(s))).body.exams[0].submission;
    expect(view).toMatchObject({ status: "verified", overallScore: Math.round(p.mid), rewardDays: 7, withinPredictedRange: true });
    expect(view.predicted).toMatchObject({ low: p.low, mid: p.mid, high: p.high });

    // decided once
    expect((await env.api().post(`/admin/real-results/${r.body.id}/decision`).set(bearer(admin)).send({ decision: "reject", note: "oops" }).expect(409)).body.error).toBe("already_decided");
    // and it leaves the pending queue
    const pending = (await env.api().get("/admin/real-results").set(bearer(admin))).body.items as { id: string }[];
    expect(pending.some((i) => i.id === r.body.id)).toBe(false);
    const verified = (await env.api().get("/admin/real-results").query({ status: "verified" }).set(bearer(admin))).body.items as { id: string }[];
    expect(verified.some((i) => i.id === r.body.id)).toBe(true);
  });

  it("the reward is the same whatever the student scored", async () => {
    const low = await student();
    const high = await student();
    await resultsAreOut();
    const a = await send(low, { overallScore: 120 }).expect(201);
    const b = await send(high, { overallScore: 380 }).expect(201);
    await env.api().post(`/admin/real-results/${a.body.id}/decision`).set(bearer(admin)).send({ decision: "verify" }).expect(200);
    await env.api().post(`/admin/real-results/${b.body.id}/decision`).set(bearer(admin)).send({ decision: "verify" }).expect(200);
    const rewards = await env.pg.query<{ reward_days: number; rewarded_at: Date }>("SELECT reward_days, rewarded_at FROM result_submissions WHERE id = ANY($1::uuid[])", [[a.body.id, b.body.id]]);
    expect(rewards.rows.map((r) => r.reward_days)).toEqual([7, 7]);
    const days = await env.pg.query<{ d: string }>(
      "SELECT extract(epoch FROM (expires_at - starts_at))::text AS d FROM subscriptions WHERE source_ref = ANY($1::text[])",
      [[`real_result:${a.body.id}`, `real_result:${b.body.id}`]],
    );
    expect(days.rows.map((r) => Number(r.d))).toEqual([7 * 86400, 7 * 86400]);
  });

  it("a rejection needs a reason, gives no reward and writes no result", async () => {
    const s = await student();
    await resultsAreOut();
    const r = await send(s).expect(201);
    expect((await env.api().post(`/admin/real-results/${r.body.id}/decision`).set(bearer(admin)).send({ decision: "reject" }).expect(400)).body.error).toBe("note_required");
    await env.api().post(`/admin/real-results/${r.body.id}/decision`).set(bearer(admin)).send({ decision: "reject", note: "The name on the slip is not yours." }).expect(200);
    expect((await env.pg.query("SELECT 1 FROM real_results WHERE student_id = $1", [s.id])).rows).toHaveLength(0);
    expect((await env.pg.query("SELECT 1 FROM subscriptions WHERE user_id = $1 AND source_ref = $2", [s.id, `real_result:${r.body.id}`])).rows).toHaveLength(0);
    expect((await env.pg.query("SELECT 1 FROM result_slips WHERE submission_id = $1", [r.body.id])).rows).toHaveLength(0);
  });

  it("verifies per-subject grades for WASSCE", async () => {
    const s = await registerStudent(env, { dob: "2000-01-01", nickname: `Wass${++n}x` });
    await env.api().put("/me/exams").set(bearer(s)).send({ exams: [{ exam: "WASSCE", subjects: ["english", "mathematics"], primary: true }] }).expect(200);
    await env.api().put("/admin/exam-date").set(bearer(admin)).send({ exam: "WASSCE", date: "2026-10-12", resultsReleasedOn: "2026-10-20" }).expect(200);
    env.clock.set(new Date("2026-10-21T09:00:00Z"));
    const r = await send(s, { exam: "WASSCE", overallScore: null, subjects: [{ subject: "english", grade: "b2" }, { subject: "mathematics", grade: "C4" }] }).expect(201);
    await env.api().post(`/admin/real-results/${r.body.id}/decision`).set(bearer(admin)).send({ decision: "verify" }).expect(200);
    const real = await env.pg.query<{ subject: string; grade: string; score: number | null }>("SELECT subject, grade, score FROM real_results WHERE student_id = $1 ORDER BY subject", [s.id]);
    expect(real.rows).toEqual([{ subject: "english", grade: "B2", score: null }, { subject: "mathematics", grade: "C4", score: null }]);
  });
});

// ------------------------------------------------------------------ checking the predictor

describe("comparing predictions with real results", () => {
  it("counts how often the real score fell inside the predicted range", async () => {
    const reviewer = await makeStaff(env, "content_reviewer");
    await env.api().get("/admin/real-results-accuracy").set(bearer(reviewer)).expect(403);
    const a = await student();
    const b = await student();
    const pa = await withPrediction(a);
    const pb = await withPrediction(b);
    await resultsAreOut();
    const ra = await send(a, { overallScore: Math.round(pa.mid) }).expect(201); // inside
    const rb = await send(b, { overallScore: Math.min(400, Math.round(pb.high) + 40) }).expect(201); // outside
    for (const id of [ra.body.id, rb.body.id]) await env.api().post(`/admin/real-results/${id}/decision`).set(bearer(admin)).send({ decision: "verify" }).expect(200);
    const acc = (await env.api().get("/admin/real-results-accuracy").query({ exam: "UTME" }).set(bearer(admin)).expect(200)).body;
    expect(acc.pairs).toBeGreaterThanOrEqual(2);
    expect(acc.withinRangePercent).toBeGreaterThan(0);
    expect(acc.withinRangePercent).toBeLessThan(100);
    expect(acc.note).toMatch(/Too few/);
  });
});

// ------------------------------------------------------------------ analytics

describe("recording that a result was submitted", () => {
  it("adds a result_submitted event and a consent event", async () => {
    const s = await student();
    await resultsAreOut();
    await send(s).expect(201);
    const ev = await env.pg.query<{ event: string; props: Record<string, unknown> }>("SELECT event, props FROM analytics_events WHERE user_id = $1 AND event IN ('result_submitted','consent') ORDER BY id", [s.id]);
    expect(ev.rows.map((e) => e.event)).toContain("result_submitted");
    expect(ev.rows.find((e) => e.event === "result_submitted")!.props).toMatchObject({ exam: "UTME" });
    expect(JSON.stringify(ev.rows)).not.toMatch(/250/); // the score itself is not copied into analytics
  });
});
