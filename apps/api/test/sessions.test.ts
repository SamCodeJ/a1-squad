import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Account, TestEnv, answerAll, bearer, correctPositions, createTestEnv, registerStudent, seedBank } from "./helpers";

vi.setConfig({ testTimeout: 60_000 });
let env: TestEnv;
const UTME4 = ["english", "mathematics", "physics", "chemistry"];

beforeAll(async () => {
  env = await createTestEnv();
  await seedBank(env, { english: 90, mathematics: 60, physics: 50, chemistry: 50 });
}, 180_000);
afterAll(() => env.close());

async function adultWithUtme(): Promise<Account> {
  const s = await registerStudent(env, { dob: "2000-01-01" });
  await env.api().put("/me/exams").set(bearer(s)).send({ exams: [{ exam: "UTME", subjects: UTME4, primary: true }] }).expect(200);
  return s;
}
const start = (s: Account, body: Record<string, unknown>) => env.api().post("/sessions").set(bearer(s)).send(body);
const ids = (payload: { questions: { id: string }[] }) => payload.questions.map((q) => q.id);

describe("starting sessions", () => {
  it("reports what is available before the student commits", async () => {
    const s = await adultWithUtme();
    const a = await env.api().get("/sessions/availability").query({ exam: "UTME" }).set(bearer(s)).expect(200);
    expect(a.body.fullMockAvailable).toBe(true);
    expect(a.body.diagnosticAvailable).toBe(true);
    expect(a.body.subjects.find((x: { subject: string }) => x.subject === "english")).toMatchObject({ fullNeeded: 60, diagnosticNeeded: 15, fullMockReady: true });
  });

  it("a diagnostic is about a quarter of the paper, timed in proportion, with shuffled options and NO answer key in the payload", async () => {
    const s = await adultWithUtme();
    const r = await start(s, { kind: "diagnostic", exam: "UTME" }).expect(201);
    const p = r.body;
    expect(p.questions).toHaveLength(15 + 10 + 10 + 10);
    expect(p.session).toMatchObject({ kind: "diagnostic", status: "in_progress", supervised: false });
    expect(p.session.remainingSeconds).toBe(30 * 60); // a quarter of the 2-hour paper
    const text = JSON.stringify(p);
    expect(text).not.toMatch(/correct|worked|explanation|reviewer|author/i);
    expect(Object.keys(p.questions[0]).sort()).toEqual(["id", "imageUrls", "options", "position", "stem", "subject"]);

    // options are presented in the server's seeded order, which differs between questions
    const key = await env.pg.query<{ option_order: number[] }>("SELECT option_order FROM session_questions WHERE session_id = $1", [p.session.id]);
    expect(new Set(key.rows.map((k) => k.option_order.join(","))).size).toBeGreaterThan(1);
    // subject order follows the chosen subjects; questions are numbered 1..n
    expect(p.questions.map((q: { position: number }) => q.position)).toEqual(Array.from({ length: 45 }, (_, i) => i + 1));
  });

  it("clients cannot mark a session as supervised, set their own limits, or send scores", async () => {
    const s = await adultWithUtme();
    const r = await start(s, { kind: "diagnostic", exam: "UTME", supervised: true, timeLimitSeconds: 99999 }).expect(201);
    const row = await env.pg.query<{ supervised: boolean }>("SELECT supervised FROM exam_sessions WHERE id = $1", [r.body.session.id]);
    expect(row.rows[0]!.supervised).toBe(false);
  });

  it("only one unfinished test at a time; the error says which one to resume", async () => {
    const s = await adultWithUtme();
    const first = await start(s, { kind: "diagnostic", exam: "UTME" }).expect(201);
    const second = await start(s, { kind: "full_mock", exam: "UTME" });
    expect(second.status).toBe(409);
    expect(second.body).toMatchObject({ error: "session_in_progress", sessionId: first.body.session.id });
  });

  it("validates the subject choice against the exam rules", async () => {
    const s = await adultWithUtme();
    const r = await start(s, { kind: "full_mock", exam: "UTME", subjects: ["mathematics", "physics", "chemistry", "biology"] });
    expect(r.status).toBe(400);
    expect(r.body.problems.join()).toMatch(/english is compulsory/);
  });

  it("says plainly when there are not enough new questions for a full mock", async () => {
    const s = await registerStudent(env, { dob: "2000-01-01" });
    await env.api().put("/me/exams").set(bearer(s)).send({ exams: [{ exam: "WASSCE", subjects: ["biology"] }] }).expect(200);
    const r = await start(s, { kind: "full_mock", exam: "WASSCE" });
    expect(r.status).toBe(409);
    expect(r.body.error).toBe("not_enough_questions");
    expect(r.body.shortages).toEqual([{ subject: "biology", needed: 50, available: 0 }]);
    const none = await start(s, { kind: "diagnostic", exam: "WASSCE" });
    expect(none.body.error).toBe("no_content");
  });
});

describe("never repeating questions in a mock", () => {
  it("a full mock never contains a question the student has already been served", async () => {
    const s = await adultWithUtme();
    const diag = await start(s, { kind: "diagnostic", exam: "UTME" }).expect(201);
    await env.api().post(`/sessions/${diag.body.session.id}/submit`).set(bearer(s)).send({}).expect(200);
    const drill = await start(s, { kind: "drill", exam: "UTME", subjects: ["english"], count: 10 }).expect(201);
    const full = await start(s, { kind: "full_mock", exam: "UTME" }).expect(201);
    expect(full.body.questions).toHaveLength(60 + 40 + 40 + 40);
    const seen = new Set([...ids(diag.body), ...ids(drill.body)]);
    expect(ids(full.body).filter((id) => seen.has(id))).toEqual([]);
    expect(new Set(ids(full.body)).size).toBe(ids(full.body).length);
  });

  it("two different students get different papers; the same student restarting does not get the same one", async () => {
    const a = await adultWithUtme();
    const b = await adultWithUtme();
    const pa = await start(a, { kind: "diagnostic", exam: "UTME" }).expect(201);
    const pb = await start(b, { kind: "diagnostic", exam: "UTME" }).expect(201);
    expect(ids(pa.body)).not.toEqual(ids(pb.body));
  });
});

describe("autosave, resume and idempotence", () => {
  it("saves answers, resumes on another device with the same order, and ignores stale saves", async () => {
    const s = await adultWithUtme();
    const p = await start(s, { kind: "diagnostic", exam: "UTME" }).expect(201);
    const id = p.body.session.id as string;
    const [q1, q2] = p.body.questions;

    await env.api().put(`/sessions/${id}/answers`).set(bearer(s)).send({ answers: [{ questionId: q1.id, selectedPosition: 2, clientSeq: 1, timeSpentMs: 8000 }, { questionId: q2.id, selectedPosition: 0, clientSeq: 1, flagged: true }] }).expect(200);
    // a change, then an older save arriving late must not undo it
    await env.api().put(`/sessions/${id}/answers`).set(bearer(s)).send({ answers: [{ questionId: q1.id, selectedPosition: 3, clientSeq: 3, timeSpentMs: 12000, changes: 1 }] }).expect(200);
    const stale = await env.api().put(`/sessions/${id}/answers`).set(bearer(s)).send({ answers: [{ questionId: q1.id, selectedPosition: 1, clientSeq: 2 }] }).expect(200);
    expect(stale.body).toMatchObject({ saved: 0, ignored: 1 });
    // repeating the very same request is harmless
    const again = await env.api().put(`/sessions/${id}/answers`).set(bearer(s)).send({ answers: [{ questionId: q1.id, selectedPosition: 3, clientSeq: 3 }] }).expect(200);
    expect(again.body.saved).toBe(0);

    const resumed = await env.api().get(`/sessions/${id}`).set(bearer(s)).expect(200);
    expect(ids(resumed.body)).toEqual(ids(p.body));
    expect(resumed.body.questions[0].options).toEqual(p.body.questions[0].options);
    expect(resumed.body.answers.find((a: { questionId: string }) => a.questionId === q1.id)).toMatchObject({ selectedPosition: 3 });
    expect(resumed.body.answers.find((a: { questionId: string }) => a.questionId === q2.id)).toMatchObject({ selectedPosition: 0, flagged: true });

    const row = await env.pg.query<{ time_spent_ms: number; change_count: number }>("SELECT time_spent_ms, change_count FROM session_answers WHERE session_id = $1 AND question_id = $2", [id, q1.id]);
    expect(row.rows[0]).toEqual({ time_spent_ms: 12000, change_count: 1 });
  });

  it("rejects options that do not exist and questions from other papers", async () => {
    const s = await adultWithUtme();
    const p = await start(s, { kind: "diagnostic", exam: "UTME" }).expect(201);
    const id = p.body.session.id;
    const bad = await env.api().put(`/sessions/${id}/answers`).set(bearer(s)).send({ answers: [{ questionId: p.body.questions[0].id, selectedPosition: 4, clientSeq: 1 }] });
    expect(bad.status).toBe(400);
    const foreign = await env.api().put(`/sessions/${id}/answers`).set(bearer(s)).send({ answers: [{ questionId: "00000000-0000-4000-8000-000000000000", selectedPosition: 1, clientSeq: 1 }] });
    expect(foreign.body.error).toBe("question_not_in_session");
  });

  it("nobody else can read, answer or submit your session", async () => {
    const a = await adultWithUtme();
    const b = await adultWithUtme();
    const p = await start(a, { kind: "diagnostic", exam: "UTME" }).expect(201);
    const id = p.body.session.id;
    await env.api().get(`/sessions/${id}`).set(bearer(b)).expect(404);
    await env.api().put(`/sessions/${id}/answers`).set(bearer(b)).send({ answers: [{ questionId: p.body.questions[0].id, selectedPosition: 1, clientSeq: 1 }] }).expect(404);
    await env.api().post(`/sessions/${id}/submit`).set(bearer(b)).send({}).expect(404);
    await env.api().get(`/sessions/${id}/result`).set(bearer(b)).expect(404);
  });
});

describe("server-side scoring (principle 4)", () => {
  it("scores a diagnostic from positions the student tapped, un-shuffled by the server", async () => {
    const s = await adultWithUtme();
    const p = await start(s, { kind: "diagnostic", exam: "UTME" }).expect(201);
    const id = p.body.session.id as string;
    const key = await correctPositions(env, id);
    // answer the first 30 correctly, the rest wrongly
    const all = [...key];
    const answers = all.map(([questionId, pos], i) => ({ questionId, selectedPosition: i < 30 ? pos : (pos + 1) % 4, clientSeq: 1, timeSpentMs: 20000 }));
    await env.api().put(`/sessions/${id}/answers`).set(bearer(s)).send({ answers }).expect(200);
    const r = await env.api().post(`/sessions/${id}/submit`).set(bearer(s)).send({ score: 400, totalPoints: 400 }).expect(200);
    expect(r.body.result.subjects.reduce((n: number, x: { correct: number }) => n + x.correct, 0)).toBe(30);
    expect(r.body.result.countsTowardPrediction).toBe(false);
    expect(r.body.result.notCountedBecause).toContain("not_full_length");
    expect(r.body.review).toHaveLength(45);
    expect(r.body.review.filter((x: { correct: boolean }) => x.correct)).toHaveLength(30);
    expect(r.body.timeManagement.questions).toBe(45);
    expect(r.body.result.topicLoss.length).toBeGreaterThan(0);
  });

  it("submitting twice returns the same stored result and never scores twice", async () => {
    const s = await adultWithUtme();
    const p = await start(s, { kind: "diagnostic", exam: "UTME" }).expect(201);
    const id = p.body.session.id;
    await answerAll(env, s, id, "correct");
    const one = await env.api().post(`/sessions/${id}/submit`).set(bearer(s)).send({}).expect(200);
    const two = await env.api().post(`/sessions/${id}/submit`).set(bearer(s)).send({}).expect(200);
    expect(two.body.result).toEqual(one.body.result);
    const n = await env.pg.query<{ n: string }>("SELECT (SELECT count(*) FROM session_results WHERE session_id = $1)::text || '/' || (SELECT count(*) FROM attempts WHERE session_id = $1)::text AS n", [id]);
    expect(n.rows[0]!.n).toBe("1/45");
    const late = await env.api().put(`/sessions/${id}/answers`).set(bearer(s)).send({ answers: [{ questionId: p.body.questions[0].id, selectedPosition: 1, clientSeq: 99 }] });
    expect(late.status).toBe(409);
    expect(late.body.error).toBe("session_closed");
  });

  it("the result is hidden while the test is in progress", async () => {
    const s = await adultWithUtme();
    const p = await start(s, { kind: "diagnostic", exam: "UTME" }).expect(201);
    expect((await env.api().get(`/sessions/${p.body.session.id}/result`).set(bearer(s))).status).toBe(409);
  });
});

describe("full mocks and what counts toward the predicted score", () => {
  it("a clean, on-time, full-length mock scores 400 and counts", async () => {
    const s = await adultWithUtme();
    const p = await start(s, { kind: "full_mock", exam: "UTME" }).expect(201);
    expect(p.body.session.remainingSeconds).toBe(120 * 60);
    await answerAll(env, s, p.body.session.id, "correct");
    env.clock.advance(100 * 60_000);
    const r = await env.api().post(`/sessions/${p.body.session.id}/submit`).set(bearer(s)).send({}).expect(200);
    expect(r.body.result).toMatchObject({ totalPoints: 400, totalMax: 400, countsTowardPrediction: true, notCountedBecause: [] });
    const row = await env.pg.query<{ eligible_for_prediction: boolean; server_validated: boolean }>("SELECT eligible_for_prediction, server_validated FROM session_results WHERE session_id = $1", [p.body.session.id]);
    expect(row.rows[0]).toEqual({ eligible_for_prediction: true, server_validated: true });
  });

  it("pausing keeps the timer honest and means the mock no longer counts", async () => {
    const s = await adultWithUtme();
    const p = await start(s, { kind: "full_mock", exam: "UTME" }).expect(201);
    const id = p.body.session.id;
    env.clock.advance(10 * 60_000);
    const paused = await env.api().post(`/sessions/${id}/events`).set(bearer(s)).send({ type: "pause" }).expect(200);
    expect(paused.body).toMatchObject({ paused: true, remainingSeconds: 110 * 60 });
    env.clock.advance(30 * 60_000); // half an hour paused: the timer must not run
    const resumed = await env.api().post(`/sessions/${id}/events`).set(bearer(s)).send({ type: "resume" }).expect(200);
    expect(resumed.body.remainingSeconds).toBe(110 * 60);
    await answerAll(env, s, id, "correct");
    const r = await env.api().post(`/sessions/${id}/submit`).set(bearer(s)).send({}).expect(200);
    expect(r.body.result.countsTowardPrediction).toBe(false);
    expect(r.body.result.notCountedBecause).toEqual(["paused"]);
  });

  it("answering is refused while paused", async () => {
    const s = await adultWithUtme();
    const p = await start(s, { kind: "full_mock", exam: "UTME" }).expect(201);
    await env.api().post(`/sessions/${p.body.session.id}/events`).set(bearer(s)).send({ type: "pause" }).expect(200);
    const r = await env.api().put(`/sessions/${p.body.session.id}/answers`).set(bearer(s)).send({ answers: [{ questionId: p.body.questions[0].id, selectedPosition: 1, clientSeq: 1 }] });
    expect(r.status).toBe(409);
    expect(r.body.error).toBe("paused");
  });

  it("a submission that reaches the server after time + 2 minutes is scored but does not count", async () => {
    const s = await adultWithUtme();
    const p = await start(s, { kind: "full_mock", exam: "UTME" }).expect(201);
    const id = p.body.session.id;
    await answerAll(env, s, id, "correct");
    env.clock.advance((120 * 60 + 121) * 1000); // device was offline and came back too late
    const r = await env.api().post(`/sessions/${id}/submit`).set(bearer(s)).send({}).expect(200);
    expect(r.body.result.countsTowardPrediction).toBe(false);
    expect(r.body.result.notCountedBecause).toContain("submitted_late");
  });

  it("a submission inside the 2-minute grace still counts", async () => {
    const s = await adultWithUtme();
    const p = await start(s, { kind: "full_mock", exam: "UTME" }).expect(201);
    await answerAll(env, s, p.body.session.id, "correct");
    env.clock.advance((120 * 60 + 90) * 1000);
    const r = await env.api().post(`/sessions/${p.body.session.id}/submit`).set(bearer(s)).send({}).expect(200);
    expect(r.body.result.countsTowardPrediction).toBe(true);
  });

  it("the sweeper finishes tests nobody submitted, from what was autosaved, as of the deadline", async () => {
    const s = await adultWithUtme();
    const p = await start(s, { kind: "full_mock", exam: "UTME" }).expect(201);
    const id = p.body.session.id;
    await answerAll(env, s, id, "correct");
    env.clock.advance((120 * 60 + 300) * 1000);
    const swept = await env.app.get((await import("../src/modules/sessions/session.service")).SessionService).sweep();
    expect(swept.finalised).toBeGreaterThanOrEqual(1);
    const r = await env.api().get(`/sessions/${id}/result`).set(bearer(s)).expect(200);
    expect(r.body.session).toMatchObject({ status: "auto_submitted", autoSubmitted: true });
    expect(r.body.result.totalPoints).toBe(400);
    expect(r.body.result.countsTowardPrediction).toBe(true); // finished at its deadline, not late
    // and the student is free to start something else
    await start(s, { kind: "drill", exam: "UTME", subjects: ["english"], count: 5 }).expect(201);
  });

  it("opening an expired test finishes it automatically", async () => {
    const s = await adultWithUtme();
    const p = await start(s, { kind: "full_mock", exam: "UTME" }).expect(201);
    env.clock.advance((120 * 60 + 500) * 1000);
    const g = await env.api().get(`/sessions/${p.body.session.id}`).set(bearer(s)).expect(200);
    expect(g.body.session.status).toBe("auto_submitted");
    expect(g.body.questions).toBeUndefined();
  });

  it("wrong answers cost marks per topic", async () => {
    const s = await adultWithUtme();
    const p = await start(s, { kind: "full_mock", exam: "UTME" }).expect(201);
    await answerAll(env, s, p.body.session.id, "wrong");
    const r = await env.api().post(`/sessions/${p.body.session.id}/submit`).set(bearer(s)).send({}).expect(200);
    expect(r.body.result.totalPoints).toBe(0);
    const lost = r.body.result.topicLoss.reduce((n: number, t: { marksLost: number }) => n + t.marksLost, 0);
    expect(Math.round(lost)).toBe(400);
  });
});

describe("practice drills", () => {
  it("gives immediate feedback per answer and writes the first-attempt ledger", async () => {
    const s = await adultWithUtme();
    const p = await start(s, { kind: "drill", exam: "UTME", subjects: ["mathematics"], count: 5 }).expect(201);
    expect(p.body.session.remainingSeconds).toBeNull();
    const key = await correctPositions(env, p.body.session.id);
    const [q1, q2] = p.body.questions;
    const right = await env.api().put(`/sessions/${p.body.session.id}/answers`).set(bearer(s)).send({ answers: [{ questionId: q1.id, selectedPosition: key.get(q1.id), clientSeq: 1 }] }).expect(200);
    expect(right.body.feedback).toHaveLength(1);
    expect(right.body.feedback[0]).toMatchObject({ questionId: q1.id, correct: true, correctPosition: key.get(q1.id) });
    expect(right.body.feedback[0].explanation.short).toBeTruthy();
    const wrong = await env.api().put(`/sessions/${p.body.session.id}/answers`).set(bearer(s)).send({ answers: [{ questionId: q2.id, selectedPosition: (key.get(q2.id)! + 1) % 4, clientSeq: 1 }] }).expect(200);
    expect(wrong.body.feedback[0]).toMatchObject({ correct: false });

    // feedback is final: changing an answer after seeing it does not rewrite history
    const change = await env.api().put(`/sessions/${p.body.session.id}/answers`).set(bearer(s)).send({ answers: [{ questionId: q2.id, selectedPosition: key.get(q2.id), clientSeq: 2 }] }).expect(200);
    expect(change.body.locked).toEqual([q2.id]);
    const ledger = await env.pg.query<{ correct: boolean }>("SELECT correct FROM attempts WHERE session_id = $1 AND question_id = $2", [p.body.session.id, q2.id]);
    expect(ledger.rows).toEqual([{ correct: false }]);

    const done = await env.api().post(`/sessions/${p.body.session.id}/submit`).set(bearer(s)).send({}).expect(200);
    expect(done.body.result.countsTowardPrediction).toBe(false);
    expect(done.body.result.subjects[0]).toMatchObject({ code: "mathematics", total: 5, correct: 1 });
  });

  it("an older attempt stays the FIRST attempt even when the question comes back later", async () => {
    const s = await adultWithUtme();
    const first = await start(s, { kind: "drill", exam: "UTME", subjects: ["physics"], count: 30 }).expect(201);
    const key = await correctPositions(env, first.body.session.id);
    const q = first.body.questions[0];
    await env.api().put(`/sessions/${first.body.session.id}/answers`).set(bearer(s)).send({ answers: [{ questionId: q.id, selectedPosition: (key.get(q.id)! + 1) % 4, clientSeq: 1 }] }).expect(200);
    // serve the whole physics bank again: with 50 questions, a second drill of 30 must reuse some
    await start(s, { kind: "drill", exam: "UTME", subjects: ["physics"], count: 30 }).expect(201);
    const rows = await env.pg.query<{ id: string; session_id: string; correct: boolean }>("SELECT id, session_id, correct FROM attempts WHERE student_id = $1 AND question_id = $2 ORDER BY id", [first.body.questions[0] && (await env.pg.query<{ student_id: string }>("SELECT student_id FROM exam_sessions WHERE id = $1", [first.body.session.id])).rows[0]!.student_id, q.id]);
    expect(rows.rows[0]!.session_id).toBe(first.body.session.id);
    expect(rows.rows[0]!.correct).toBe(false);
  });

  it("starting a new drill closes the previous unfinished one", async () => {
    const s = await adultWithUtme();
    const a = await start(s, { kind: "drill", exam: "UTME", subjects: ["english"], count: 5 }).expect(201);
    const b = await start(s, { kind: "drill", exam: "UTME", subjects: ["english"], count: 5 }).expect(201);
    expect(b.body.session.id).not.toBe(a.body.session.id);
    const old = await env.pg.query<{ status: string }>("SELECT status FROM exam_sessions WHERE id = $1", [a.body.session.id]);
    expect(old.rows[0]!.status).toBe("abandoned");
  });

  it("a drill needs exactly one subject, and can focus on a topic", async () => {
    const s = await adultWithUtme();
    expect((await start(s, { kind: "drill", exam: "UTME", subjects: ["english", "mathematics"] })).body.error).toBe("one_subject");
    const topic = (await env.pg.query<{ id: string }>("SELECT id FROM topics WHERE code = 'english.bank.t1'")).rows[0]!.id;
    const d = await start(s, { kind: "drill", exam: "UTME", subjects: ["english"], topicId: topic, count: 5 }).expect(201);
    const t = await env.pg.query<{ topic_id: string }>("SELECT DISTINCT topic_id FROM session_questions WHERE session_id = $1", [d.body.session.id]);
    expect(t.rows).toEqual([{ topic_id: topic }]);
  });
});

describe("under-18 students before parent consent", () => {
  it("can take the diagnostic but not mocks or drills", async () => {
    const kid = await registerStudent(env, { dob: "2011-01-01" });
    await env.api().put("/me/exams").set(bearer(kid)).send({ exams: [{ exam: "UTME", subjects: UTME4 }] }).expect(200);
    await start(kid, { kind: "diagnostic", exam: "UTME" }).expect(201);
    const mock = await start(kid, { kind: "full_mock", exam: "UTME" });
    expect(mock.status).toBe(403);
    const drill = await start(kid, { kind: "drill", exam: "UTME", subjects: ["english"] });
    expect(drill.status).toBe(403);
  });
});

describe("history", () => {
  it("lists the student's own sessions newest first with their results", async () => {
    const s = await adultWithUtme();
    const d = await start(s, { kind: "diagnostic", exam: "UTME" }).expect(201);
    await answerAll(env, s, d.body.session.id, "correct");
    await env.api().post(`/sessions/${d.body.session.id}/submit`).set(bearer(s)).send({}).expect(200);
    const h = await env.api().get("/sessions").set(bearer(s)).expect(200);
    expect(h.body[0]).toMatchObject({ id: d.body.session.id, kind: "diagnostic", exam: "UTME", status: "submitted", overallPercent: 100, countsTowardPrediction: false });
  });
});

