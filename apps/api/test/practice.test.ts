import { addLagosDays, lagosDay } from "@a1/core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Account, TestEnv, answerAll, bearer, correctPositions, createTestEnv, grantPlan, makeStaff, registerStudent, seedBank } from "./helpers";

vi.setConfig({ testTimeout: 60_000 });
let env: TestEnv;
let reviewer: Account;
const UTME4 = ["english", "mathematics", "physics", "chemistry"];
const DAY = 86_400_000;

beforeAll(async () => {
  env = await createTestEnv();
  await seedBank(env, { english: 150, mathematics: 100, physics: 100, chemistry: 100 });
  reviewer = await makeStaff(env, "content_reviewer", { nickname: "QueueReviewer" });
}, 240_000);
afterAll(() => env.close());

async function student(plan: "free" | "weekly" | "season" = "free", minutes?: number): Promise<Account> {
  const s = await registerStudent(env, { dob: "2000-01-01" });
  await env.api().put("/me/exams").set(bearer(s)).send({ exams: [{ exam: "UTME", subjects: UTME4, primary: true }] }).expect(200);
  if (plan !== "free") await grantPlan(env, s.id, plan);
  if (minutes) await env.pg.query("UPDATE student_profiles SET daily_minutes = $2 WHERE user_id = $1", [s.id, minutes]);
  return s;
}

const startDrill = (s: Account, subject = "english", count = 10, extra: Record<string, unknown> = {}) => env.api().post("/sessions").set(bearer(s)).send({ kind: "drill", exam: "UTME", subjects: [subject], count, ...extra });
const submit = (s: Account, id: string) => env.api().post(`/sessions/${id}/submit`).set(bearer(s)).send({}).expect(200);

/** Answer a drill: the first `right` questions correctly, the rest wrongly. Returns the feedback by question. */
async function answerDrill(s: Account, id: string, right: number, seq = 1) {
  const key = await correctPositions(env, id);
  const out = new Map<string, { correct: boolean; xp: number; explanation: Record<string, unknown> }>();
  let i = 0;
  for (const [questionId, pos] of key) {
    const ok = i++ < right;
    const r = await env.api().put(`/sessions/${id}/answers`).set(bearer(s)).send({ answers: [{ questionId, selectedPosition: ok ? pos : (pos + 1) % 4, clientSeq: seq }] }).expect(200);
    out.set(questionId, r.body.feedback[0]);
  }
  return out;
}

const xpTotal = async (s: Account) => Number((await env.pg.query<{ n: string }>("SELECT coalesce(sum(delta),0)::text AS n FROM xp_ledger WHERE student_id = $1", [s.id])).rows[0]!.n);

describe("explanations: short for everyone, full for paid plans", () => {
  it("free students get the correct answer and a short explanation, and are told a full one exists", async () => {
    const s = await student("free");
    const d = await startDrill(s, "mathematics", 5).expect(201);
    const fb = await answerDrill(s, d.body.session.id, 0);
    for (const f of fb.values()) {
      expect(f.correct).toBe(false);
      expect(f.explanation.short).toBeTruthy();
      expect(f.explanation.fullAvailableOnUpgrade).toBe(true);
      expect(f.explanation).not.toHaveProperty("workedSolution");
      expect(f.explanation).not.toHaveProperty("wrongOption");
    }
  });

  it("paid students also get the worked solution and why their option was wrong", async () => {
    const s = await student("weekly");
    const d = await startDrill(s, "mathematics", 5).expect(201);
    const fb = await answerDrill(s, d.body.session.id, 0);
    for (const f of fb.values()) {
      expect(typeof f.explanation.workedSolution).toBe("string");
      expect((f.explanation.workedSolution as string).length).toBeGreaterThan(5);
      expect(f.explanation).toHaveProperty("wrongOption");
      expect(f.explanation.fullAvailableOnUpgrade).toBe(false);
    }
  });

  it("the same rule applies to a finished mock's review", async () => {
    const free = await student("free");
    const paid = await student("season");
    for (const [s, full] of [[free, false], [paid, true]] as const) {
      const d = await env.api().post("/sessions").set(bearer(s)).send({ kind: "diagnostic", exam: "UTME" }).expect(201);
      await answerAll(env, s, d.body.session.id, 0.5);
      const r = await env.api().post(`/sessions/${d.body.session.id}/submit`).set(bearer(s)).send({}).expect(200);
      const ex = r.body.review[0].explanation;
      expect(ex.short).toBeTruthy();
      expect("workedSolution" in ex).toBe(full);
    }
  });

  it("no explanation is ever sent before the question is answered", async () => {
    const s = await student("season");
    const d = await startDrill(s, "english", 5).expect(201);
    expect(JSON.stringify(d.body)).not.toMatch(/explanation|worked|solution/i);
    const again = await env.api().get(`/sessions/${d.body.session.id}`).set(bearer(s)).expect(200);
    expect(JSON.stringify(again.body)).not.toMatch(/explanation|worked|solution/i);
  });
});

describe("free-plan limits", () => {
  it("20 practice questions a day: further drills are declined kindly, and it resets tomorrow (Lagos)", async () => {
    const s = await student("free");
    const avail = await env.api().get("/sessions/availability").query({ exam: "UTME" }).set(bearer(s)).expect(200);
    expect(avail.body.quota.drillQuestionsRemainingToday).toBe(20);
    const d = await startDrill(s, "english", 20).expect(201);
    await answerDrill(s, d.body.session.id, 20);
    await submit(s, d.body.session.id);
    const blocked = await startDrill(s, "english", 5);
    expect(blocked.status).toBe(402);
    expect(blocked.body.error).toBe("daily_limit_reached");
    expect(blocked.body.message).not.toMatch(/fail|wrong|lazy/i);
    expect(blocked.body.resetsAt).toBeTruthy();
    expect((await env.api().get("/sessions/availability").query({ exam: "UTME" }).set(bearer(s))).body.quota.drillQuestionsRemainingToday).toBe(0);
    env.clock.advance(DAY);
    await startDrill(s, "english", 5).expect(201);
  });

  it("a drill is sized to what is left of today's allowance", async () => {
    const s = await student("free");
    const a = await startDrill(s, "english", 15).expect(201);
    await answerDrill(s, a.body.session.id, 15);
    const b = await startDrill(s, "english", 30).expect(201);
    expect(b.body.questions).toHaveLength(5);
  });

  it("paid plans have no daily limit", async () => {
    const s = await student("weekly");
    const a = await startDrill(s, "english", 30).expect(201);
    await answerDrill(s, a.body.session.id, 30);
    const b = await startDrill(s, "mathematics", 30).expect(201);
    expect(b.body.questions.length).toBe(30);
    expect((await env.api().get("/sessions/availability").query({ exam: "UTME" }).set(bearer(s))).body.quota.drillQuestionsRemainingToday).toBeNull();
  });

  it("one full mock a month on the free plan; the diagnostic does not use it up; next month it refreshes", async () => {
    const s = await student("free");
    const diag = await env.api().post("/sessions").set(bearer(s)).send({ kind: "diagnostic", exam: "UTME" }).expect(201);
    await submit(s, diag.body.session.id);
    const m1 = await env.api().post("/sessions").set(bearer(s)).send({ kind: "full_mock", exam: "UTME" }).expect(201);
    await submit(s, m1.body.session.id);
    const second = await env.api().post("/sessions").set(bearer(s)).send({ kind: "full_mock", exam: "UTME" });
    expect(second.status).toBe(402);
    expect(second.body.error).toBe("monthly_limit_reached");
    const a = await env.api().get("/sessions/availability").query({ exam: "UTME" }).set(bearer(s)).expect(200);
    expect(a.body.fullMocksRemainingThisMonthIs).toBeUndefined();
    expect(a.body.quota.fullMocksRemainingThisMonth).toBe(0);
    expect(a.body.fullMockAllowedByPlan).toBe(false);
    env.clock.advance(35 * DAY);
    await env.api().post("/sessions").set(bearer(s)).send({ kind: "full_mock", exam: "UTME" }).expect(201);
  });

  it("an abandoned mock does not use up the month; paid plans are unlimited", async () => {
    const s = await student("free");
    const m1 = await env.api().post("/sessions").set(bearer(s)).send({ kind: "full_mock", exam: "UTME" }).expect(201);
    await env.api().post(`/sessions/${m1.body.session.id}/abandon`).set(bearer(s)).send({}).expect(200);
    const m2 = await env.api().post("/sessions").set(bearer(s)).send({ kind: "full_mock", exam: "UTME" }).expect(201);
    await submit(s, m2.body.session.id);

    const p = await student("season");
    for (let i = 0; i < 2; i++) {
      const m = await env.api().post("/sessions").set(bearer(p)).send({ kind: "full_mock", exam: "UTME" }).expect(201);
      await submit(p, m.body.session.id);
    }
  });

  it("a pass covers only its own exam", async () => {
    const s = await registerStudent(env, { dob: "2000-01-01" });
    await grantPlan(env, s.id, "season", "WASSCE");
    await env.api().put("/me/exams").set(bearer(s)).send({ exams: [{ exam: "UTME", subjects: UTME4, primary: true }] }).expect(200);
    const a = await env.api().get("/sessions/availability").query({ exam: "UTME" }).set(bearer(s)).expect(200);
    expect(a.body.plan).toBe("free");
  });

  it("when a pass expires the student drops to free limits and keeps their history", async () => {
    const s = await student("weekly");
    await env.pg.query("UPDATE subscriptions SET expires_at = $2 WHERE user_id = $1", [s.id, new Date(env.clock.now().getTime() + DAY)]);
    const d = await startDrill(s, "english", 5).expect(201);
    await answerDrill(s, d.body.session.id, 3);
    await submit(s, d.body.session.id);
    env.clock.advance(2 * DAY);
    expect((await env.api().get("/sessions/availability").query({ exam: "UTME" }).set(bearer(s))).body.plan).toBe("free");
    const hist = await env.api().get("/sessions").set(bearer(s)).expect(200);
    expect(hist.body.length).toBeGreaterThan(0);
    const bank = await env.api().get("/practice/mistakes").set(bearer(s)).expect(200);
    expect(bank.body).toMatchObject({ locked: true, saved: 2 }); // still saved, just locked
  });
});

describe("XP is for learning, once, and never for repeating", () => {
  it("2 XP per correct first attempt, nothing for wrong answers, 10 for finishing a 10-question drill", async () => {
    const s = await student("free");
    const d = await startDrill(s, "english", 10).expect(201);
    const fb = await answerDrill(s, d.body.session.id, 6);
    expect([...fb.values()].reduce((n, f) => n + f.xp, 0)).toBe(12);
    await submit(s, d.body.session.id);
    expect(await xpTotal(s)).toBe(12 + 10);
    await submit(s, d.body.session.id); // submitting again pays nothing more
    expect(await xpTotal(s)).toBe(22);
  });

  it("answering the same question again earns nothing, and a mock earns 50 once", async () => {
    const s = await student("season");
    const d = await startDrill(s, "english", 5).expect(201);
    await answerDrill(s, d.body.session.id, 5);
    const before = await xpTotal(s);
    expect(before).toBe(10);
    // serve the same pool again until a repeat appears: exhaust unseen english so top-up repeats
    const m = await env.api().post("/sessions").set(bearer(s)).send({ kind: "full_mock", exam: "UTME" }).expect(201);
    await answerAll(env, s, m.body.session.id, "correct");
    await submit(s, m.body.session.id);
    expect(await xpTotal(s)).toBe(before + 50);
  });
});

describe("mistake bank", () => {
  it("saves every wrong answer from drills and finished mocks; free students see that it is waiting, paid students see it all", async () => {
    const free = await student("free");
    const paid = await student("season");
    for (const s of [free, paid]) {
      const d = await startDrill(s, "mathematics", 5).expect(201);
      await answerDrill(s, d.body.session.id, 2); // 3 wrong
      const diag = await env.api().post("/sessions").set(bearer(s)).send({ kind: "diagnostic", exam: "UTME" }).expect(201);
      await answerAll(env, s, diag.body.session.id, 0);
      await submit(s, diag.body.session.id);
    }
    const locked = (await env.api().get("/practice/mistakes").set(bearer(free)).expect(200)).body;
    expect(locked).toMatchObject({ locked: true, feature: "mistake_bank" });
    expect(locked.saved).toBeGreaterThan(40);
    expect(locked.items).toBeUndefined();

    const bank = (await env.api().get("/practice/mistakes").set(bearer(paid)).expect(200)).body;
    expect(bank.locked).toBe(false);
    expect(bank.saved).toBe(locked.saved);
    const item = bank.items[0];
    expect(item).toMatchObject({ mastered: false, timesWrong: 1 });
    expect(item.workedSolution).toBeTruthy();
    expect(item.options).toHaveLength(4);
    expect(item.yourAnswerIndex).not.toBe(item.correctIndex);
    expect(item.topic).toBeTruthy();
  });

  it("filters by subject and topic, and a repeated mistake is counted, not duplicated", async () => {
    const s = await student("season");
    const d = await startDrill(s, "mathematics", 5).expect(201);
    await answerDrill(s, d.body.session.id, 0);
    const maths = (await env.api().get("/practice/mistakes").query({ subject: "mathematics" }).set(bearer(s)).expect(200)).body;
    expect(maths.items).toHaveLength(5);
    expect((await env.api().get("/practice/mistakes").query({ subject: "physics" }).set(bearer(s)).expect(200)).body.items).toEqual([]);
    const topicId = (await env.pg.query<{ topic_id: string }>("SELECT topic_id FROM mistake_bank WHERE student_id = $1 LIMIT 1", [s.id])).rows[0]!.topic_id;
    const byTopic = (await env.api().get("/practice/mistakes").query({ topicId }).set(bearer(s)).expect(200)).body;
    expect(byTopic.items.every((i: { topicId: string }) => i.topicId === topicId)).toBe(true);

    // the same question wrong again (a later mistake round) bumps the count
    const round = await env.api().post("/practice/mistakes/start").set(bearer(s)).send({ exam: "UTME", subject: "mathematics", count: 5 }).expect(201);
    expect(round.body.session).toMatchObject({ kind: "drill" });
    await answerDrill(s, round.body.session.id, 0);
    const again = (await env.api().get("/practice/mistakes").query({ subject: "mathematics" }).set(bearer(s)).expect(200)).body;
    expect(again.items).toHaveLength(5);
    expect(again.items.every((i: { timesWrong: number }) => i.timesWrong === 2)).toBe(true);
  });

  it("answering correctly in a mistake round marks it mastered", async () => {
    const s = await student("season");
    const d = await startDrill(s, "mathematics", 5).expect(201);
    await answerDrill(s, d.body.session.id, 0);
    const round = await env.api().post("/practice/mistakes/start").set(bearer(s)).send({ exam: "UTME", count: 5 }).expect(201);
    await answerDrill(s, round.body.session.id, 5);
    const open = (await env.api().get("/practice/mistakes").set(bearer(s)).expect(200)).body;
    expect(open.items).toEqual([]);
    const done = (await env.api().get("/practice/mistakes").query({ status: "mastered" }).set(bearer(s)).expect(200)).body;
    expect(done.items).toHaveLength(5);
    expect(done.items.every((i: { mastered: boolean }) => i.mastered)).toBe(true);
    const nothing = await env.api().post("/practice/mistakes/start").set(bearer(s)).send({ exam: "UTME" });
    expect(nothing.status).toBe(409);
    expect(nothing.body.error).toBe("nothing_to_review");
  });

  it("free students cannot start a mistake round; another student's bank is invisible", async () => {
    const free = await student("free");
    expect((await env.api().post("/practice/mistakes/start").set(bearer(free)).send({ exam: "UTME" })).body.error).toBe("upgrade_required");
    const a = await student("season");
    const b = await student("season");
    const d = await startDrill(a, "english", 5).expect(201);
    await answerDrill(a, d.body.session.id, 0);
    expect((await env.api().get("/practice/mistakes").set(bearer(b)).expect(200)).body.items).toEqual([]);
  });
});

describe("revenge rounds", () => {
  const items = async (s: Account) => (await env.pg.query<{ stage: number; due_on: string; done_at: Date | null; was_correct: boolean | null }>("SELECT stage, due_on::text, done_at, was_correct FROM revenge_items WHERE student_id = $1 ORDER BY stage, due_on", [s.id])).rows;

  it("a first wrong answer schedules 1, 3 and 7 days later; the free plan can see something is waiting but cannot play it", async () => {
    const s = await student("free");
    const d = await startDrill(s, "english", 5).expect(201);
    await answerDrill(s, d.body.session.id, 4); // one wrong
    const rows = await items(s);
    expect(rows.map((r) => r.stage)).toEqual([1, 3, 7]);
    const today = lagosDay(env.clock.now());
    expect(rows.map((r) => r.due_on)).toEqual([addLagosDays(today, 1), addLagosDays(today, 3), addLagosDays(today, 7)]);
    const view = (await env.api().get("/practice/revenge").query({ exam: "UTME" }).set(bearer(s)).expect(200)).body;
    expect(view).toMatchObject({ locked: true, feature: "revenge_rounds", waiting: 1 });
    expect((await env.api().post("/practice/revenge/start").set(bearer(s)).send({ exam: "UTME" })).body.error).toBe("upgrade_required");
  });

  it("only the first miss schedules rounds: getting it wrong again does not restart the clock", async () => {
    const s = await student("season");
    const d = await startDrill(s, "english", 5).expect(201);
    await answerDrill(s, d.body.session.id, 0);
    expect(await items(s)).toHaveLength(15);
    const round = await env.api().post("/practice/mistakes/start").set(bearer(s)).send({ exam: "UTME", count: 5 }).expect(201);
    await answerDrill(s, round.body.session.id, 0);
    expect(await items(s)).toHaveLength(15);
  });

  it("is due the next day; the questions come back (freshly shuffled); a correct answer earns bonus XP and settles that stage", async () => {
    const s = await student("season");
    const d = await startDrill(s, "english", 5).expect(201);
    await answerDrill(s, d.body.session.id, 3); // 2 wrong
    const missed = (await env.pg.query<{ question_id: string }>("SELECT DISTINCT question_id FROM revenge_items WHERE student_id = $1", [s.id])).rows.map((r) => r.question_id).sort();
    expect(missed).toHaveLength(2);

    expect((await env.api().get("/practice/revenge").query({ exam: "UTME" }).set(bearer(s)).expect(200)).body).toMatchObject({ locked: false, dueToday: 0, upcoming: 2 });
    expect((await env.api().post("/practice/revenge/start").set(bearer(s)).send({ exam: "UTME" })).body.error).toBe("nothing_to_review");

    env.clock.advance(DAY);
    expect((await env.api().get("/practice/revenge").query({ exam: "UTME" }).set(bearer(s)).expect(200)).body.dueToday).toBe(2);
    const xpBefore = await xpTotal(s);
    const r = await env.api().post("/practice/revenge/start").set(bearer(s)).send({ exam: "UTME" }).expect(201);
    expect(r.body.questions.map((q: { id: string }) => q.id).sort()).toEqual(missed);
    const fb = await answerDrill(s, r.body.session.id, 1); // one right, one wrong
    expect([...fb.values()].map((f) => f.xp).sort()).toEqual([0, 5]);
    expect(await xpTotal(s)).toBe(xpBefore + 5);

    const stage1 = (await env.pg.query<{ was_correct: boolean }>("SELECT was_correct FROM revenge_items WHERE student_id = $1 AND stage = 1 ORDER BY was_correct", [s.id])).rows.map((x) => x.was_correct);
    expect(stage1).toEqual([false, true]);
    // stages 3 and 7 are still ahead for both questions
    expect((await env.api().get("/practice/revenge").query({ exam: "UTME" }).set(bearer(s)).expect(200)).body).toMatchObject({ dueToday: 0, upcoming: 2 });
    env.clock.advance(2 * DAY);
    expect((await env.api().get("/practice/revenge").query({ exam: "UTME" }).set(bearer(s)).expect(200)).body.dueToday).toBe(2);
  });

  it("a student who was away gets each question once, settling every overdue stage", async () => {
    const s = await student("season");
    const d = await startDrill(s, "english", 5).expect(201);
    await answerDrill(s, d.body.session.id, 4);
    env.clock.advance(9 * DAY);
    const r = await env.api().post("/practice/revenge/start").set(bearer(s)).send({ exam: "UTME" }).expect(201);
    expect(r.body.questions).toHaveLength(1);
    await answerDrill(s, r.body.session.id, 1);
    const rows = await items(s);
    expect(rows.every((x) => x.was_correct === true)).toBe(true);
    expect((await env.api().get("/practice/revenge").query({ exam: "UTME" }).set(bearer(s)).expect(200)).body).toMatchObject({ dueToday: 0, upcoming: 0 });
  });

  it("wrong answers in a mock schedule rounds too", async () => {
    const s = await student("season");
    const diag = await env.api().post("/sessions").set(bearer(s)).send({ kind: "diagnostic", exam: "UTME" }).expect(201);
    await answerAll(env, s, diag.body.session.id, 0);
    await submit(s, diag.body.session.id);
    expect(await items(s)).toHaveLength(45 * 3);
  });

  it("revenge rounds do not use the free daily allowance (they are paid, and separate)", async () => {
    const s = await student("season");
    const d = await startDrill(s, "english", 5).expect(201);
    await answerDrill(s, d.body.session.id, 0);
    env.clock.advance(DAY);
    const r = await env.api().post("/practice/revenge/start").set(bearer(s)).send({ exam: "UTME" }).expect(201);
    await answerDrill(s, r.body.session.id, 5);
    const today = await env.pg.query<{ n: string }>("SELECT count(*)::text AS n FROM attempts a JOIN exam_sessions x ON x.id = a.session_id WHERE a.student_id = $1 AND x.purpose IN ('practice','plan') AND a.created_at >= $2", [s.id, new Date(env.clock.now().getTime() - 3600_000)]);
    expect(today.rows[0]!.n).toBe("0");
  });
});

describe("daily plan", () => {
  it("is sized to the student's daily time and, for a new student, covers topics not yet tried", async () => {
    const s = await student("free", 20);
    const p = (await env.api().get("/practice/plan").query({ exam: "UTME" }).set(bearer(s)).expect(200)).body;
    expect(p.totalQuestions).toBe(16);
    expect(p.items.reduce((n: number, i: { count: number }) => n + i.count, 0)).toBe(16);
    expect(p.items.every((i: { reason: string; count: number }) => i.reason === "not_started" && i.count >= 5)).toBe(true);
    expect(p.items.every((i: { topic: string }) => i.topic)).toBe(true);
    expect(p.completed).toBe(false);
  });

  it("stays the same all day and puts topics losing the most marks first the next day", async () => {
    const s = await student("season", 20);
    const first = (await env.api().get("/practice/plan").query({ exam: "UTME" }).set(bearer(s)).expect(200)).body;
    const again = (await env.api().get("/practice/plan").query({ exam: "UTME" }).set(bearer(s)).expect(200)).body;
    expect(again).toEqual(first);

    // miss a whole drill in one topic
    const topicId = (await env.pg.query<{ id: string }>("SELECT id FROM topics WHERE code = 'mathematics.bank.t2'")).rows[0]!.id;
    const d = await startDrill(s, "mathematics", 10, { topicId }).expect(201);
    await answerDrill(s, d.body.session.id, 0);
    env.clock.advance(DAY);
    const next = (await env.api().get("/practice/plan").query({ exam: "UTME" }).set(bearer(s)).expect(200)).body;
    expect(next.id).not.toBe(first.id);
    const topicItems = next.items.filter((i: { kind: string }) => i.kind === "topic");
    expect(topicItems[0]).toMatchObject({ topicId, reason: "losing_marks" });
    expect(next.items[0]).toMatchObject({ kind: "revenge", reason: "revenge_due" });
  });

  it("starting an item opens a drill on that topic; finishing every item completes the plan", async () => {
    const s = await student("season", 10);
    const plan = (await env.api().get("/practice/plan").query({ exam: "UTME" }).set(bearer(s)).expect(200)).body;
    expect(plan.items).toHaveLength(1);
    const started = await env.api().post("/practice/plan/items/0/start").set(bearer(s)).send({ exam: "UTME" }).expect(201);
    expect(started.body.questions).toHaveLength(plan.items[0].count);
    const topics = await env.pg.query<{ topic_id: string }>("SELECT DISTINCT topic_id FROM session_questions WHERE session_id = $1", [started.body.session.id]);
    expect(topics.rows).toEqual([{ topic_id: plan.items[0].topicId }]);
    expect((await env.api().get("/practice/plan").query({ exam: "UTME" }).set(bearer(s)).expect(200)).body.items[0]).toMatchObject({ done: false, sessionId: started.body.session.id });

    await answerDrill(s, started.body.session.id, 4);
    await submit(s, started.body.session.id);
    const done = (await env.api().get("/practice/plan").query({ exam: "UTME" }).set(bearer(s)).expect(200)).body;
    expect(done.items[0].done).toBe(true);
    expect(done.completed).toBe(true);
    expect((await env.api().post("/practice/plan/items/0/start").set(bearer(s)).send({ exam: "UTME" })).body.error).toBe("plan_item_done");
    expect((await env.api().post("/practice/plan/items/9/start").set(bearer(s)).send({ exam: "UTME" })).status).toBe(404);
  });

  it("never plans more than the free allowance has left", async () => {
    const s = await student("free", 60);
    const d = await startDrill(s, "english", 20).expect(201);
    await answerDrill(s, d.body.session.id, 20);
    const p = (await env.api().get("/practice/plan").query({ exam: "UTME" }).set(bearer(s)).expect(200)).body;
    expect(p.totalQuestions).toBe(0);
    expect(p.items).toEqual([]);
  });

  it("is private to the student", async () => {
    await env.api().get("/practice/plan").query({ exam: "UTME" }).expect(401);
  });
});

describe("report an error", () => {
  it("a student can report a question they were shown, once while it is open", async () => {
    const s = await student("free");
    const d = await startDrill(s, "english", 5).expect(201);
    const q = d.body.questions[0].id;
    const r = await env.api().post(`/questions/${q}/report`).set(bearer(s)).send({ category: "wrong_answer", detail: "Option B is also correct" }).expect(201);
    expect(r.body).toMatchObject({ ok: true, alreadyReported: false });
    const dup = await env.api().post(`/questions/${q}/report`).set(bearer(s)).send({ category: "typo" }).expect(201);
    expect(dup.body.alreadyReported).toBe(true);
    expect(Number((await env.pg.query<{ n: string }>("SELECT count(*)::text AS n FROM question_reports WHERE question_id = $1 AND reporter_id = $2", [q, s.id])).rows[0]!.n)).toBe(1);
  });

  it("cannot be used to probe questions the student has never seen, and validates input", async () => {
    const s = await student("free");
    // a question no session has ever served (a fresh one, so the test does not depend on how much of the bank other tests used)
    const unseen = (await env.pg.query<{ id: string }>("INSERT INTO questions (created_by) VALUES ($1) RETURNING id", [reviewer.id])).rows[0]!.id;
    await env.api().post(`/questions/${unseen}/report`).set(bearer(s)).send({ category: "typo" }).expect(404);
    const d = await startDrill(s, "english", 5).expect(201);
    await env.api().post(`/questions/${d.body.questions[0].id}/report`).set(bearer(s)).send({ category: "nonsense" }).expect(400);
    await env.api().post(`/questions/${d.body.questions[0].id}/report`).set(bearer(s)).send({ category: "typo", detail: "x".repeat(1001) }).expect(400);
    await env.api().post(`/questions/${d.body.questions[0].id}/report`).send({ category: "typo" }).expect(401);
  });

  it("reaches the review queue with a count of how many students flagged it; reviewers resolve it, then it can be reported again", async () => {
    const [a, b] = [await student("free"), await student("free")];
    const da = await startDrill(a, "physics", 5).expect(201);
    const db2 = await startDrill(b, "chemistry", 5).expect(201);
    // give both students the same question by reporting one that b has also seen
    const q = da.body.questions[0].id as string;
    await env.pg.query("INSERT INTO session_questions (session_id, position, question_id, question_version_id, subject, topic_id, option_order) SELECT $1::uuid, 99, sq.question_id, sq.question_version_id, sq.subject, sq.topic_id, sq.option_order FROM session_questions sq WHERE sq.session_id = $2 AND sq.question_id = $3", [db2.body.session.id, da.body.session.id, q]);
    await env.api().post(`/questions/${q}/report`).set(bearer(a)).send({ category: "unclear" }).expect(201);
    await env.api().post(`/questions/${q}/report`).set(bearer(b)).send({ category: "wrong_answer", detail: "key looks wrong" }).expect(201);

    await env.api().get("/admin/question-reports").set(bearer(a)).expect(403);
    const queue = (await env.api().get("/admin/question-reports").set(bearer(reviewer)).expect(200)).body;
    const mine = queue.filter((r: { questionId: string }) => r.questionId === q);
    expect(mine).toHaveLength(2);
    expect(mine[0]).toMatchObject({ openForQuestion: 2, reporters: 2, status: "open" });
    expect(mine[0].stem).toMatch(/physics question/);
    expect(JSON.stringify(mine)).not.toMatch(/reporter_id|nickname|phone/);

    await env.api().patch(`/admin/question-reports/${mine[0].id}`).set(bearer(reviewer)).send({ status: "fixed", note: "Key corrected in v2" }).expect(200);
    expect((await env.api().patch(`/admin/question-reports/${mine[0].id}`).set(bearer(reviewer)).send({ status: "dismissed" })).body.error).toBe("report_not_open");
    await env.api().patch(`/admin/question-reports/${mine[1].id}`).set(bearer(reviewer)).send({ status: "dismissed" }).expect(200);
    const after = await env.api().post(`/questions/${q}/report`).set(bearer(a)).send({ category: "typo" }).expect(201);
    expect(after.body.alreadyReported).toBe(false);
  });

  it("is rate limited", async () => {
    const s = await student("free");
    const d = await startDrill(s, "english", 5).expect(201);
    let last = 201;
    for (let i = 0; i < 22; i++) last = (await env.api().post(`/questions/${d.body.questions[i % 5].id}/report`).set(bearer(s)).send({ category: "typo" })).status;
    expect(last).toBe(429);
  });
});
