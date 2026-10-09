import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Account, TestEnv, answerAll, bearer, createTestEnv, grantPlan, makeStaff, registerStudent, seedBank } from "./helpers";

vi.setConfig({ testTimeout: 60_000 });
let env: TestEnv;
let admin: Account;
const UTME4 = ["english", "mathematics", "physics", "chemistry"];

beforeAll(async () => {
  env = await createTestEnv();
  await seedBank(env, { english: 150, mathematics: 100, physics: 100, chemistry: 100 });
  admin = await makeStaff(env, "platform_admin", { nickname: "CutoffAdmin" });
}, 240_000);
afterAll(() => env.close());

async function student(plan: "season" | "weekly" | "free" = "season"): Promise<Account> {
  const s = await registerStudent(env, { dob: "2000-01-01" });
  await env.api().put("/me/exams").set(bearer(s)).send({ exams: [{ exam: "UTME", subjects: UTME4, primary: true }] }).expect(200);
  if (plan !== "free") await grantPlan(env, s.id, plan);
  return s;
}

async function finish(s: Account, kind: "diagnostic" | "full_mock", fraction: number | "correct" | "wrong") {
  const p = await env.api().post("/sessions").set(bearer(s)).send({ kind, exam: "UTME" }).expect(201);
  await answerAll(env, s, p.body.session.id, fraction);
  env.clock.advance(60 * 60_000);
  await env.api().post(`/sessions/${p.body.session.id}/submit`).set(bearer(s)).send({}).expect(200);
  return p.body.session.id as string;
}

describe("result report", () => {
  it("lists marks lost per topic and weak topics ranked by marks recoverable, with topic names", async () => {
    const s = await student();
    const id = await finish(s, "diagnostic", 0.5);
    const r = (await env.api().get(`/reports/result/${id}`).set(bearer(s)).expect(200)).body;
    expect(r.result.topicLoss.length).toBeGreaterThan(0);
    expect(r.result.topicLoss[0].topic).toMatch(/topic \d/);
    expect(r.weakTopics.length).toBeGreaterThan(0);
    const rec = r.weakTopics.map((w: { marksRecoverable: number }) => w.marksRecoverable);
    expect([...rec].sort((a, b) => b - a)).toEqual(rec);
    for (const w of r.weakTopics) {
      expect(w.marksRecoverable).toBeLessThanOrEqual(w.marksLost);
      expect(w.topic).toBeTruthy();
    }
    expect(r.timeManagement.questions).toBe(45);
    expect(r.mistakes).toBe(r.weakTopics.reduce((n: number, w: { wrong: number }) => n + w.wrong, 0));
    expect(r.result.difficultyAdjustedPercent).not.toBeNull();
  });

  it("is private to the student and unavailable until the test is finished", async () => {
    const a = await student();
    const b = await student();
    const id = await finish(a, "diagnostic", 1);
    await env.api().get(`/reports/result/${id}`).set(bearer(b)).expect(404);
    await env.api().get(`/reports/result/${id}`).expect(401);
    const open = await env.api().post("/sessions").set(bearer(b)).send({ kind: "diagnostic", exam: "UTME" }).expect(201);
    await env.api().get(`/reports/result/${open.body.session.id}`).set(bearer(b)).expect(409);
  });
});

describe("predicted score (beta)", () => {
  it("has nothing to show before any test, then an early, wider estimate from the diagnostic, then a sharper range from a full mock", async () => {
    const s = await student();
    const none = (await env.api().get("/reports/prediction").query({ exam: "UTME" }).set(bearer(s)).expect(200)).body;
    expect(none.prediction).toMatchObject({ status: "none", basis: "none" });
    expect(none.readiness.level).toBe("not_enough_data");

    await finish(s, "diagnostic", 0.6);
    const early = (await env.api().get("/reports/prediction").query({ exam: "UTME" }).set(bearer(s)).expect(200)).body;
    expect(early.prediction).toMatchObject({ status: "ok", kind: "utme_scaled", basis: "diagnostic", beta: true });
    expect(early.prediction.note).toMatch(/not a guarantee/);

    await finish(s, "full_mock", 0.6);
    const sure = (await env.api().get("/reports/prediction").query({ exam: "UTME" }).set(bearer(s)).expect(200)).body;
    expect(sure.prediction.basis).toBe("full_mocks");
    expect(sure.prediction.high - sure.prediction.low).toBeLessThan(early.prediction.high - early.prediction.low);
    expect(sure.prediction.mid).toBeGreaterThan(200);
    expect(sure.prediction.mid).toBeLessThan(280);
    expect(sure.prediction.low).toBeLessThanOrEqual(sure.prediction.mid);
    expect(sure.prediction.high).toBeGreaterThanOrEqual(sure.prediction.mid);
  });

  it("only full, clean mocks count: a paused mock and a drill do not move it", async () => {
    const s = await student();
    await finish(s, "full_mock", 0.5);
    const before = (await env.api().get("/reports/prediction").query({ exam: "UTME" }).set(bearer(s)).expect(200)).body.prediction;

    const p = await env.api().post("/sessions").set(bearer(s)).send({ kind: "full_mock", exam: "UTME" }).expect(201);
    await env.api().post(`/sessions/${p.body.session.id}/events`).set(bearer(s)).send({ type: "pause" }).expect(200);
    await env.api().post(`/sessions/${p.body.session.id}/events`).set(bearer(s)).send({ type: "resume" }).expect(200);
    await answerAll(env, s, p.body.session.id, "correct");
    await env.api().post(`/sessions/${p.body.session.id}/submit`).set(bearer(s)).send({}).expect(200);
    const drill = await env.api().post("/sessions").set(bearer(s)).send({ kind: "drill", exam: "UTME", subjects: ["physics"], count: 10 }).expect(201);
    await answerAll(env, s, drill.body.session.id, "correct");
    await env.api().post(`/sessions/${drill.body.session.id}/submit`).set(bearer(s)).send({}).expect(200);

    const after = (await env.api().get("/reports/prediction").query({ exam: "UTME" }).set(bearer(s)).expect(200)).body.prediction;
    expect(after.mid).toBe(before.mid);
    expect(after.usedSessionIds).toEqual(before.usedSessionIds);
  });

  it("recent improvement lifts the range, shows a trend and is stored once per set of mocks", async () => {
    const s = await student();
    await finish(s, "full_mock", 0.35);
    env.clock.advance(7 * 86_400_000);
    await finish(s, "full_mock", 0.8);
    const a = (await env.api().get("/reports/prediction").query({ exam: "UTME" }).set(bearer(s)).expect(200)).body;
    await env.api().get("/reports/prediction").query({ exam: "UTME" }).set(bearer(s)).expect(200);
    expect(a.prediction.trendPercent).toBeGreaterThan(30);
    expect(a.prediction.mid).toBeGreaterThan(0.5 * 400); // the newer, stronger mock carries more weight
    const hist = (await env.api().get("/reports/prediction/history").query({ exam: "UTME" }).set(bearer(s)).expect(200)).body;
    expect(hist).toHaveLength(1);
    expect(hist[0]).toMatchObject({ basis: "full_mocks" });
  });

  it("contains no effort data: XP and streak fields never appear in the report", async () => {
    const s = await student();
    await finish(s, "full_mock", 0.5);
    const text = JSON.stringify((await env.api().get("/reports/readiness").query({ exam: "UTME" }).set(bearer(s)).expect(200)).body);
    expect(text).not.toMatch(/xp|streak|badge|rank/i);
  });
});

describe("targets and cut-offs", () => {
  async function seedCutoff(inst = "University of Lagos", course = "Medicine", score = 280, year = 2026) {
    const i = (await env.api().post("/admin/institutions").set(bearer(admin)).send({ name: inst, shortName: "UNILAG", state: "Lagos" })).body.id
      ?? (await env.pg.query<{ id: string }>("SELECT id FROM institutions WHERE lower(name) = lower($1)", [inst])).rows[0]!.id;
    const c = (await env.api().post("/admin/courses").set(bearer(admin)).send({ name: course })).body.id
      ?? (await env.pg.query<{ id: string }>("SELECT id FROM courses WHERE lower(name) = lower($1)", [course])).rows[0]!.id;
    const r = await env.api().put("/admin/cutoffs").set(bearer(admin)).send({ institutionId: i, courseId: c, exam: "UTME", year, minScore: score, source: "TEST FIXTURE - not a real cut-off" }).expect(200);
    return { institutionId: i as string, courseId: c as string, cutoffId: r.body.id as string };
  }

  it("only platform admins edit cut-offs, every change is audited, and each carries a source", async () => {
    const s = await student();
    await env.api().put("/admin/cutoffs").set(bearer(s)).send({}).expect(403);
    await env.api().post("/admin/institutions").set(bearer(s)).send({ name: "Nope University" }).expect(403);
    const { institutionId, courseId, cutoffId } = await seedCutoff("Audit Test University", "Law", 250);
    const noSource = await env.api().put("/admin/cutoffs").set(bearer(admin)).send({ institutionId, courseId, exam: "UTME", year: 2026, minScore: 255 });
    expect(noSource.status).toBe(400);
    const tooHigh = await env.api().put("/admin/cutoffs").set(bearer(admin)).send({ institutionId, courseId, exam: "UTME", year: 2026, minScore: 401, source: "typo" });
    expect(tooHigh.body.error).toBe("cutoff_out_of_range");
    const update = await env.api().put("/admin/cutoffs").set(bearer(admin)).send({ institutionId, courseId, exam: "UTME", year: 2026, minScore: 260, source: "Revised list" }).expect(200);
    expect(update.body).toMatchObject({ id: cutoffId, created: false });
    const audit = await env.pg.query<{ before: { minScore: number } | null; after: { minScore: number } }>("SELECT before, after FROM audit_log WHERE target_type = 'cutoff' AND target_id = $1 ORDER BY at, id", [cutoffId]);
    expect(audit.rows).toHaveLength(2);
    expect(audit.rows[1]!.before!.minScore).toBe(250);
    expect(audit.rows[1]!.after.minScore).toBe(260);
  });

  it("students search by institution or course and cannot use % as a wildcard", async () => {
    const s = await student();
    await seedCutoff("University of Ibadan", "Pharmacy", 270);
    const hit = await env.api().get("/cutoffs").query({ exam: "UTME", query: "ibad" }).set(bearer(s)).expect(200);
    expect(hit.body.map((c: { institution: string }) => c.institution)).toContain("University of Ibadan");
    const byCourse = await env.api().get("/cutoffs").query({ exam: "UTME", query: "pharm" }).set(bearer(s)).expect(200);
    expect(byCourse.body[0]).toMatchObject({ course: "Pharmacy", minScore: 270, year: 2026 });
    expect(byCourse.body[0].source).toBeTruthy();
    const wild = await env.api().get("/cutoffs").query({ exam: "UTME", query: "%" }).set(bearer(s)).expect(200);
    expect(wild.body).toEqual([]);
  });

  it("choosing a cut-off sets the target to it; a student may aim higher but not lower", async () => {
    const s = await student();
    const { cutoffId } = await seedCutoff("Obafemi Awolowo University", "Computer Science", 262.5);
    const set = await env.api().put("/me/target").set(bearer(s)).send({ exam: "UTME", cutoffId }).expect(200);
    expect(set.body).toMatchObject({ score: 263, institution: "Obafemi Awolowo University", course: "Computer Science", cutoffMinScore: 262.5 });
    const lower = await env.api().put("/me/target").set(bearer(s)).send({ exam: "UTME", cutoffId, score: 250 });
    expect(lower.body.error).toBe("below_cutoff");
    const higher = await env.api().put("/me/target").set(bearer(s)).send({ exam: "UTME", cutoffId, score: 300 }).expect(200);
    expect(higher.body.score).toBe(300);
    const profile = await env.pg.query<{ target_score: number }>("SELECT target_score FROM student_profiles WHERE user_id = $1", [s.id]);
    expect(profile.rows[0]!.target_score).toBe(300);
    const mine = (await env.api().get("/me/target").query({ exam: "UTME" }).set(bearer(s)).expect(200)).body;
    expect(mine.score).toBe(300);
  });

  it("accepts a hand-entered score, rejects impossible ones, and can be cleared", async () => {
    const s = await student();
    await env.api().put("/me/target").set(bearer(s)).send({ exam: "UTME", score: 245 }).expect(200);
    expect((await env.api().put("/me/target").set(bearer(s)).send({ exam: "UTME", score: 401 })).body.error).toBe("target_out_of_range");
    expect((await env.api().put("/me/target").set(bearer(s)).send({ exam: "UTME" })).status).toBe(400);
    expect((await env.api().put("/me/target").set(bearer(s)).send({ exam: "WASSCE", score: 300 })).body.error).toBe("target_not_supported");
    await env.api().delete("/me/target").query({ exam: "UTME" }).set(bearer(s)).expect(200);
    expect((await env.api().get("/me/target").query({ exam: "UTME" }).set(bearer(s)).expect(200)).body.score).toBeNull();
  });

  it("one student's target is invisible to another", async () => {
    const a = await student();
    const b = await student();
    await env.api().put("/me/target").set(bearer(a)).send({ exam: "UTME", score: 310 }).expect(200);
    expect((await env.api().get("/me/target").query({ exam: "UTME" }).set(bearer(b))).body.score).toBeNull();
  });
});

describe("gap to target and readiness", () => {
  it("shows the gap in marks and a verdict that follows the range", async () => {
    const s = await student();
    await finish(s, "full_mock", 0.6);
    await env.api().put("/me/target").set(bearer(s)).send({ exam: "UTME", score: 380 }).expect(200);
    const far = (await env.api().get("/reports/readiness").query({ exam: "UTME" }).set(bearer(s)).expect(200)).body;
    expect(far.gap).toMatchObject({ kind: "utme_scaled", target: 380, position: "needs_work" });
    expect(far.gap.gapToMid).toBeGreaterThan(100);
    expect(far.readiness.level).toBe("high_risk");
    expect(far.message).toMatch(/plan/i);
    expect(far.weakTopics.length).toBeGreaterThan(0);

    await env.api().put("/me/target").set(bearer(s)).send({ exam: "UTME", score: 100 }).expect(200);
    const easy = (await env.api().get("/reports/readiness").query({ exam: "UTME" }).set(bearer(s)).expect(200)).body;
    expect(easy.readiness.level).toBe("ready");
    expect(easy.gap).toMatchObject({ position: "on_track", gapToMid: 0 });
  });

  it("asks for a target when there is none, rather than guessing", async () => {
    const s = await student();
    await finish(s, "full_mock", 0.6);
    const r = (await env.api().get("/reports/readiness").query({ exam: "UTME" }).set(bearer(s)).expect(200)).body;
    expect(r.readiness.level).toBe("not_enough_data");
    expect(r.gap.kind).toBe("no_target");
  });
});

describe("readiness PDF", () => {
  it("creates a job, finishes it and serves a real PDF only to its owner", async () => {
    const s = await student();
    const other = await student();
    await finish(s, "full_mock", 0.7);
    await env.api().put("/me/target").set(bearer(s)).send({ exam: "UTME", score: 300 }).expect(200);
    const job = await env.api().post("/reports/readiness/pdf").set(bearer(s)).send({ exam: "UTME" }).expect(202);
    expect(job.body).toMatchObject({ status: "done", type: "readiness_pdf" });
    const status = await env.api().get(`/reports/jobs/${job.body.id}`).set(bearer(s)).expect(200);
    expect(status.body.fileUrl).toBe(`/reports/jobs/${job.body.id}/file`);

    const file = await env.api().get(status.body.fileUrl).set(bearer(s)).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => cb(null, Buffer.concat(chunks)));
    }).expect(200);
    expect(file.headers["content-type"]).toMatch(/application\/pdf/);
    expect(file.headers["cache-control"]).toMatch(/no-store/);
    const bytes = file.body as Buffer;
    expect(bytes.subarray(0, 5).toString()).toBe("%PDF-");
    expect(bytes.length).toBeGreaterThan(1000);

    await env.api().get(`/reports/jobs/${job.body.id}`).set(bearer(other)).expect(404);
    await env.api().get(`/reports/jobs/${job.body.id}/file`).set(bearer(other)).expect(404);
    const saved = await env.pg.query<{ status: string }>("SELECT status FROM readiness_reports WHERE job_id = $1", [job.body.id]);
    expect(saved.rows).toHaveLength(1);
  });

  it("works for a brand-new student with nothing to report yet", async () => {
    const s = await student();
    const job = await env.api().post("/reports/readiness/pdf").set(bearer(s)).send({ exam: "UTME" }).expect(202);
    expect(job.body.status).toBe("done");
  });

  it("is rate limited", async () => {
    const s = await student();
    let last = 202;
    for (let i = 0; i < 12; i++) last = (await env.api().post("/reports/readiness/pdf").set(bearer(s)).send({ exam: "UTME" })).status;
    expect(last).toBe(429);
  });
});

describe("IRT response view", () => {
  it("exposes first-time responses with the difficulty that was served", async () => {
    const s = await student();
    const id = await finish(s, "diagnostic", 0.5);
    const rows = await env.pg.query<{ n: string; has_difficulty: boolean }>("SELECT count(*)::text AS n, bool_and(served_difficulty BETWEEN 1 AND 5) AS has_difficulty FROM irt_responses WHERE session_id = $1", [id]);
    expect(rows.rows[0]).toEqual({ n: "45", has_difficulty: true });
  });
});

describe("what each plan sees (R1.4, R1.6)", () => {
  it("free: the score and the top 3 weak topics, with the rest locked and a way to unlock them", async () => {
    const free = await student("free");
    const paid = await student("season");
    const ids: string[] = [];
    for (const s of [free, paid]) ids.push(await finish(s, "diagnostic", 0.4));
    const f = (await env.api().get(`/reports/result/${ids[0]}`).set(bearer(free)).expect(200)).body;
    const p = (await env.api().get(`/reports/result/${ids[1]}`).set(bearer(paid)).expect(200)).body;
    expect(f.result.totalPoints).toBeGreaterThan(0);
    expect(f.result.subjects.length).toBe(4);
    expect(f.weakTopics.length).toBeLessThanOrEqual(3);
    expect(f.result.topicLoss.length).toBeLessThanOrEqual(3);
    expect(f.timeManagement).toBeNull();
    expect(f.locked).toMatchObject({ locked: true, feature: "full_topic_report", neededPlan: "weekly" });
    expect(f.locked.moreWeakTopics).toBeGreaterThan(0);
    expect(f.locked.message).toMatch(/unlock/i);
    expect(p.weakTopics.length).toBeGreaterThan(3);
    expect(p.timeManagement).not.toBeNull();
    expect(p.locked).toBeNull();
  });

  it("the predicted score needs a paid plan; the target does not", async () => {
    const free = await student("free");
    await finish(free, "full_mock", 0.6);
    await env.api().put("/me/target").set(bearer(free)).send({ exam: "UTME", score: 250 }).expect(200);
    const r = (await env.api().get("/reports/prediction").query({ exam: "UTME" }).set(bearer(free)).expect(200)).body;
    expect(r).toMatchObject({ locked: true, feature: "prediction", neededPlan: "weekly", beta: true });
    expect(r.prediction).toBeUndefined();
    expect(r.target.score).toBe(250);
    expect((await env.api().get("/reports/prediction/history").query({ exam: "UTME" }).set(bearer(free))).status).toBe(402);
    const count = await env.pg.query<{ n: string }>("SELECT count(*)::text AS n FROM predictions WHERE student_id = $1", [free.id]);
    expect(count.rows[0]!.n).toBe("0");
  });

  it("Weekly Pass: the prediction and gap, but not the readiness verdict or PDF", async () => {
    const s = await student("weekly");
    await finish(s, "full_mock", 0.6);
    await env.api().put("/me/target").set(bearer(s)).send({ exam: "UTME", score: 300 }).expect(200);
    const r = (await env.api().get("/reports/prediction").query({ exam: "UTME" }).set(bearer(s)).expect(200)).body;
    expect(r.prediction.status).toBe("ok");
    expect(r.gap.kind).toBe("utme_scaled");
    expect(r.readiness).toBeNull();
    expect(r.readinessLocked).toMatchObject({ feature: "readiness_report", neededPlan: "season" });
    expect((await env.api().get("/reports/readiness").query({ exam: "UTME" }).set(bearer(s)).expect(200)).body).toMatchObject({ locked: true, neededPlan: "season" });
    const pdf = await env.api().post("/reports/readiness/pdf").set(bearer(s)).send({ exam: "UTME" });
    expect(pdf.status).toBe(402);
    expect(pdf.body).toMatchObject({ error: "upgrade_required", feature: "pdf_report", neededPlan: "season" });
    expect((await env.api().get("/reports/prediction/history").query({ exam: "UTME" }).set(bearer(s)).expect(200)).body).toHaveLength(1);
  });

  it("an expired Season Pass no longer unlocks the readiness report", async () => {
    const s = await student("season");
    await finish(s, "full_mock", 0.6);
    await env.api().put("/me/target").set(bearer(s)).send({ exam: "UTME", score: 300 }).expect(200);
    expect((await env.api().get("/reports/readiness").query({ exam: "UTME" }).set(bearer(s)).expect(200)).body.locked).toBe(false);
    await env.pg.query("UPDATE subscriptions SET expires_at = $2 WHERE user_id = $1", [s.id, new Date(env.clock.now().getTime() - 1000)]);
    expect((await env.api().get("/reports/readiness").query({ exam: "UTME" }).set(bearer(s)).expect(200)).body.locked).toBe(true);
  });
});
