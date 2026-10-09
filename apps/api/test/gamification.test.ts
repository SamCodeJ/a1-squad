import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Account, TestEnv, answerAll, bearer, createTestEnv, grantPlan, makeStaff, registerStudent, seedBank } from "./helpers";

vi.setConfig({ testTimeout: 60_000 });
const BASE_TIME = new Date("2026-10-09T09:00:00Z"); // Friday 10:00 in Lagos; the Monday-to-Sunday week is 5-11 October
const DAY = 86_400_000;
const UTME4 = ["english", "mathematics", "physics", "chemistry"];
const examsBody = { exams: [{ exam: "UTME", subjects: UTME4, primary: true }] };

let env: TestEnv;
let platform: Account;
let schoolA: string;
let schoolB: string;
let adminA: Account;
let adminB: Account;
let teacherA: Account;

beforeAll(async () => {
  env = await createTestEnv();
  await seedBank(env, { english: 160, mathematics: 90, physics: 90, chemistry: 90 });
  platform = await makeStaff(env, "platform_admin", { nickname: "GamePlatform" });
  schoolA = await makeSchool("Gamma College");
  schoolB = await makeSchool("Delta College");
  await licence(schoolA, 60);
  await licence(schoolB, 60);
  adminA = await makeStaff(env, "school_admin", { schoolId: schoolA, nickname: "GammaAdmin" });
  adminB = await makeStaff(env, "school_admin", { schoolId: schoolB, nickname: "DeltaAdmin" });
  teacherA = await makeStaff(env, "teacher", { schoolId: schoolA, nickname: "MrGamma" });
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
async function licence(schoolId: string, seats: number) {
  await env.pg.query(
    `INSERT INTO school_licences (school_id, seats_purchased, price_per_seat_kobo, billing_cycle, period_start, period_end, status)
     VALUES ($1,$2,300000,'year','2026-09-01','2027-08-31','active')`,
    [schoolId, seats],
  );
}
/** An adult UTME student on a season pass (so the daily practice limit never gets in the way). */
async function student(o: { nickname?: string; school?: string } = {}): Promise<Account> {
  const s = await registerStudent(env, { dob: "2000-01-01", nickname: o.nickname });
  await env.api().put("/me/exams").set(bearer(s)).send(examsBody).expect(200);
  if (o.school) await env.api().put("/me/profile").set(bearer(s)).send({ schoolId: o.school }).expect(200);
  await grantPlan(env, s.id);
  return s;
}
async function drill(s: Account, mode: "correct" | "wrong" | number = "correct", count = 5) {
  const r = await env.api().post("/sessions").set(bearer(s)).send({ kind: "drill", exam: "UTME", subjects: ["english"], count }).expect(201);
  const id = r.body.session.id as string;
  await answerAll(env, s, id, mode);
  const done = await env.api().post(`/sessions/${id}/submit`).set(bearer(s)).send({}).expect(200);
  return { id, body: done.body };
}
async function diagnostic(s: Account, mode: "correct" | "wrong" | number) {
  const r = await env.api().post("/sessions").set(bearer(s)).send({ kind: "diagnostic", exam: "UTME" }).expect(201);
  await answerAll(env, s, r.body.session.id, mode);
  await env.api().post(`/sessions/${r.body.session.id}/submit`).set(bearer(s)).send({}).expect(200);
}
async function giveXp(studentId: string, amount: number, ref: string) {
  await env.pg.query("INSERT INTO xp_ledger (student_id, delta, reason, ref_type, ref_id, lagos_day, created_at) VALUES ($1,$2,'drill_completed','test',$3,'2026-10-01',$4)", [studentId, amount, ref, BASE_TIME]);
}
const home = (s: Account) => env.api().get("/me/home").set(bearer(s)).expect(200);
const newGroup = async (owner: Account, name = "Study Crew", maxSize?: number) => {
  const g = await env.api().post("/groups").set(bearer(owner)).send({ name, exam: "UTME", maxSize }).expect(201);
  const inv = await env.api().post(`/groups/${g.body.id}/invite`).set(bearer(owner)).expect(200);
  return { id: g.body.id as string, code: inv.body.code as string };
};
const joinGroup = (s: Account, code: string) => env.api().post("/groups/join").set(bearer(s)).send({ code });
const board = (s: Account, type: "class" | "friends", id: string, measure = "consistency", period = "week") =>
  env.api().get(`/groups/${type}/${id}/leaderboard`).query({ measure, period }).set(bearer(s));
const nicknames = (res: { body: { entries: { nickname: string }[] } }) => res.body.entries.map((e) => e.nickname);

// ------------------------------------------------------------------ home, XP, ranks

describe("home screen, XP and ranks", () => {
  it("a new student starts at the first rank with no streak, and the exam date is not announced yet", async () => {
    const s = await student();
    const h = (await home(s)).body;
    expect(h.exam).toBe("UTME");
    expect(h.xp).toMatchObject({ totalXp: 0, rank: { name: "JSS Rookie" } });
    expect(h.xp.next).toMatchObject({ name: "Junior Scholar", xpToGo: 100 });
    expect(h.streak).toMatchObject({ current: 0, longest: 0 });
    expect(h.countdown).toMatchObject({ exam: "UTME", examDate: null, daysLeft: null });
    expect(h.dailyTarget.done).toBe(false);
    expect(h.questionOfTheDay).toEqual({ exam: "UTME", answered: false });
  });

  it("only an admin sets the exam date; the countdown and the daily target follow", async () => {
    const s = await student();
    await env.api().put("/admin/exam-date").set(bearer(s)).send({ exam: "UTME", date: "2027-04-10" }).expect(403);
    await env.api().put("/admin/exam-date").set(bearer(platform)).send({ exam: "UTME", date: "2027-04-10", note: "Announced by JAMB" }).expect(200);
    const expected = Math.round((Date.UTC(2027, 3, 10) - Date.UTC(2026, 9, 9)) / DAY);
    const h = (await home(s)).body;
    expect(h.countdown.daysLeft).toBe(expected);
    const rows = await env.pg.query<{ after: { date: string } }>("SELECT after FROM audit_log WHERE permission = 'admin:exams:configure' ORDER BY at DESC LIMIT 1");
    expect(rows.rows[0]!.after.date).toBe("2027-04-10");
    // clearing it goes back to "not announced"
    await env.api().put("/admin/exam-date").set(bearer(platform)).send({ exam: "UTME", date: null }).expect(200);
    expect((await home(s)).body.countdown.examDate).toBeNull();
  });

  it("finishing a drill earns XP, which only learning actions can earn", async () => {
    const s = await student();
    await drill(s, "correct");
    const xp = (await env.api().get("/me/xp").set(bearer(s)).expect(200)).body;
    expect(xp.totalXp).toBeGreaterThan(0);
    expect(xp.todayXp).toBe(xp.totalXp);
    expect(xp.points).toBe(xp.totalXp);
    expect(xp.todayXp).toBeLessThanOrEqual(xp.dailyCap);
  });

  it("ranks come from the table: admins change them, and a bad ladder is refused", async () => {
    const s = await student();
    const r = await env.api().get("/ranks").set(bearer(s)).expect(200);
    expect(r.body.tiers[0]).toEqual({ atXp: 0, name: "JSS Rookie" });
    const ladder = { tiers: [{ atXp: 0, name: "Starter" }, { atXp: 50, name: "Climber" }, { atXp: 200, name: "Summit" }] };
    await env.api().put("/admin/ranks").set(bearer(s)).send(ladder).expect(403);
    await env.api().put("/admin/ranks").set(bearer(platform)).send({ tiers: [{ atXp: 10, name: "Starter" }, { atXp: 50, name: "Climber" }] }).expect(400); // must start at 0
    await env.api().put("/admin/ranks").set(bearer(platform)).send({ tiers: [{ atXp: 0, name: "Starter" }, { atXp: 50, name: "Starter" }] }).expect(400); // duplicate name
    await env.api().put("/admin/ranks").set(bearer(platform)).send(ladder).expect(200);
    await giveXp(s.id, 60, "ranks-1");
    expect((await home(s)).body.xp.rank.name).toBe("Climber");
    const audited = await env.pg.query("SELECT 1 FROM audit_log WHERE permission = 'admin:plans:write' AND target_type = 'rank_tiers'");
    expect(audited.rows.length).toBeGreaterThan(0);
    // put the standard ladder back for the other tests
    await env.api().put("/admin/ranks").set(bearer(platform)).send({ tiers: [{ atXp: 0, name: "JSS Rookie" }, { atXp: 100, name: "Junior Scholar" }, { atXp: 300, name: "SS1 Challenger" }] }).expect(200);
  });
});

// ------------------------------------------------------------------ streaks and badges

describe("streaks and badges", () => {
  it("a streak grows one qualifying day at a time and the badges arrive with the result", async () => {
    const s = await student();
    const first = await drill(s);
    expect(first.body.newBadges.map((b: { code: string }) => b.code)).toContain("first_drill");
    expect((await home(s)).body.streak).toMatchObject({ current: 1, practisedToday: true });

    env.clock.advance(DAY);
    await drill(s);
    env.clock.advance(DAY);
    const third = await drill(s);
    expect(third.body.newBadges.map((b: { code: string }) => b.code)).toContain("streak_3");

    const streak = (await env.api().get("/me/streak").set(bearer(s)).expect(200)).body;
    expect(streak).toMatchObject({ current: 3, longest: 3 });
    const badges = (await env.api().get("/me/badges").set(bearer(s)).expect(200)).body;
    expect(badges.earned.map((b: { code: string }) => b.code)).toEqual(expect.arrayContaining(["first_drill", "streak_3"]));
    expect(badges.toEarn.map((b: { code: string }) => b.code)).not.toContain("streak_3");
    expect(badges.toEarn.map((b: { code: string }) => b.code)).toContain("streak_7");
  });

  it("a badge is only ever given once", async () => {
    const s = await student();
    await drill(s);
    const again = await drill(s);
    expect(again.body.newBadges.map((b: { code: string }) => b.code)).not.toContain("first_drill");
    const n = await env.pg.query("SELECT 1 FROM student_badges WHERE student_id = $1 AND badge_code = 'first_drill'", [s.id]);
    expect(n.rows).toHaveLength(1);
  });

  it("a day with too few answers does not count toward the streak", async () => {
    const s = await student();
    const r = await env.api().post("/sessions").set(bearer(s)).send({ kind: "drill", exam: "UTME", subjects: ["english"], count: 5 }).expect(201);
    await env.api().post(`/sessions/${r.body.session.id}/submit`).set(bearer(s)).send({ answers: [] }).expect(200);
    expect((await home(s)).body.streak.current).toBe(0);
  });
});

// ------------------------------------------------------------------ question of the day

describe("question of the day", () => {
  it("is the same for everyone, answered once, and shows how many got it right", async () => {
    const a = await student();
    const b = await student();
    const q1 = (await env.api().get("/me/qotd").query({ exam: "UTME" }).set(bearer(a)).expect(200)).body;
    const q2 = (await env.api().get("/me/qotd").query({ exam: "UTME" }).set(bearer(b)).expect(200)).body;
    expect(q1.question.stem).toBe(q2.question.stem);
    expect(q1.answered).toBe(false);
    expect(q1.question).not.toHaveProperty("correctIndex");

    const ra = await env.api().post("/me/qotd/answer").set(bearer(a)).send({ exam: "UTME", selectedPosition: 0 }).expect(200);
    expect(ra.body.xp).toBeGreaterThan(0);
    const p = ra.body.correctPosition as number;
    const aRight = p === 0;
    const rb = await env.api().post("/me/qotd/answer").set(bearer(b)).send({ exam: "UTME", selectedPosition: p }).expect(200);
    expect(rb.body.correct).toBe(true);
    expect(rb.body.answers).toBeGreaterThanOrEqual(2);
    const again = await env.api().post("/me/qotd/answer").set(bearer(a)).send({ exam: "UTME", selectedPosition: 1 }).expect(409);
    expect(again.body.error).toBe("already_answered");

    // reading it again after answering shows the result
    const seen = (await env.api().get("/me/qotd").query({ exam: "UTME" }).set(bearer(a)).expect(200)).body;
    expect(seen.answered).toBe(true);
    expect(seen.result.correct).toBe(aRight);
    expect(seen.result.percentCorrect).toBe(rb.body.percentCorrect);
    expect(await home(a).then((r) => r.body.questionOfTheDay.answered)).toBe(true);
  });

  it("changes every Lagos day, and rejects an option that does not exist", async () => {
    const s = await student();
    const today = (await env.api().get("/me/qotd").query({ exam: "UTME" }).set(bearer(s)).expect(200)).body;
    await env.api().post("/me/qotd/answer").set(bearer(s)).send({ exam: "UTME", selectedPosition: 9 }).expect(400);
    env.clock.advance(DAY);
    const tomorrow = (await env.api().get("/me/qotd").query({ exam: "UTME" }).set(bearer(s)).expect(200)).body;
    expect(tomorrow.day).not.toBe(today.day);
    expect(tomorrow.question.stem).not.toBe(today.question.stem);
    expect(tomorrow.answered).toBe(false);
  });

  it("is for confirmed accounts: a child waiting for a parent cannot answer", async () => {
    const child = await registerStudent(env, { dob: "2012-03-01" });
    expect(child.status).toBe("pending_consent");
    await env.api().get("/me/qotd").query({ exam: "UTME" }).set(bearer(child)).expect(403);
  });
});

// ------------------------------------------------------------------ hints

describe("hints", () => {
  it("cost 20 practice points, never lower the rank, and give the same answer when asked again", async () => {
    const s = await student();
    await giveXp(s.id, 45, "hint-xp");
    const r = await env.api().post("/sessions").set(bearer(s)).send({ kind: "drill", exam: "UTME", subjects: ["english"], count: 5 }).expect(201);
    const sid = r.body.session.id as string;
    const key = await import("./helpers").then((h) => h.correctPositions(env, sid));
    const qid = [...key.keys()][0]!;
    const right = key.get(qid)!;

    const h1 = await env.api().post(`/sessions/${sid}/hint`).set(bearer(s)).send({ questionId: qid }).expect(200);
    expect(h1.body).toMatchObject({ cost: 20, points: 25 });
    expect(h1.body.eliminatedPosition).not.toBe(right);
    const h2 = await env.api().post(`/sessions/${sid}/hint`).set(bearer(s)).send({ questionId: qid }).expect(200);
    expect(h2.body).toMatchObject({ eliminatedPosition: h1.body.eliminatedPosition, cost: 0, points: 25 });

    const xp = (await env.api().get("/me/xp").set(bearer(s)).expect(200)).body;
    expect(xp).toMatchObject({ totalXp: 45, points: 25 });

    // 25 points buys one more hint (leaving 5), and then the next is refused
    const qid2 = [...key.keys()][1]!;
    await env.api().post(`/sessions/${sid}/hint`).set(bearer(s)).send({ questionId: qid2 }).expect(200);
    const qid3 = [...key.keys()][2]!;
    const poor = await env.api().post(`/sessions/${sid}/hint`).set(bearer(s)).send({ questionId: qid3 }).expect(402);
    expect(poor.body.error).toBe("insufficient_points");
  });

  it("are not available in a mock or diagnostic, nor for a question already answered", async () => {
    const s = await student();
    await giveXp(s.id, 100, "hint-xp-2");
    const d = await env.api().post("/sessions").set(bearer(s)).send({ kind: "diagnostic", exam: "UTME" }).expect(201);
    const key = await import("./helpers").then((h) => h.correctPositions(env, d.body.session.id));
    const refused = await env.api().post(`/sessions/${d.body.session.id}/hint`).set(bearer(s)).send({ questionId: [...key.keys()][0] }).expect(403);
    expect(refused.body.error).toBe("not_allowed_in_mock");
    await env.api().post(`/sessions/${d.body.session.id}/abandon`).set(bearer(s)).expect(200);

    const r = await env.api().post("/sessions").set(bearer(s)).send({ kind: "drill", exam: "UTME", subjects: ["english"], count: 5 }).expect(201);
    const dk = await import("./helpers").then((h) => h.correctPositions(env, r.body.session.id));
    const q = [...dk.keys()][0]!;
    await env.api().put(`/sessions/${r.body.session.id}/answers`).set(bearer(s)).send({ answers: [{ questionId: q, selectedPosition: dk.get(q), clientSeq: 1 }] }).expect(200);
    const late = await env.api().post(`/sessions/${r.body.session.id}/hint`).set(bearer(s)).send({ questionId: q }).expect(409);
    expect(late.body.error).toBe("already_answered");
    // another student's session is invisible
    const other = await student();
    await env.api().post(`/sessions/${r.body.session.id}/hint`).set(bearer(other)).send({ questionId: q }).expect(404);
  });
});

// ------------------------------------------------------------------ leaderboard settings

describe("leaderboard visibility", () => {
  it("a student can step off every leaderboard and back on", async () => {
    const s = await student();
    expect((await env.api().get("/me/leaderboard-visibility").set(bearer(s)).expect(200)).body.showOnLeaderboards).toBe(true);
    await env.api().put("/me/leaderboard-visibility").set(bearer(s)).send({ showOnLeaderboards: false }).expect(200);
    expect((await env.api().get("/me/leaderboard-visibility").set(bearer(s)).expect(200)).body.showOnLeaderboards).toBe(false);
    await env.api().put("/me/leaderboard-visibility").set(bearer(s)).send({ showOnLeaderboards: true }).expect(200);
  });
});

// ------------------------------------------------------------------ friend groups

describe("friend groups", () => {
  it("are created, joined with a code, limited in size, and visible only to members", async () => {
    const owner = await student();
    const friend = await student();
    const third = await student();
    const stranger = await student();
    const g = await newGroup(owner, "Tiny Crew", 2);
    expect(g.code).toMatch(/^[A-Z2-9]{8}$/);
    expect((await joinGroup(friend, g.code).expect(200)).body.alreadyMember).toBe(false);
    expect((await joinGroup(friend, g.code).expect(200)).body.alreadyMember).toBe(true);
    const full = await joinGroup(third, g.code).expect(409);
    expect(full.body.error).toBe("group_full");
    expect((await joinGroup(third, "ZZZZZZZZ").expect(400)).body.error).toBe("code_invalid");

    const members = await env.api().get(`/groups/friends/${g.id}/members`).set(bearer(owner)).expect(200);
    expect(members.body.members.map((m: { nickname: string }) => m.nickname).sort()).toEqual([owner.nickname, friend.nickname].sort());
    expect(JSON.stringify(members.body)).not.toContain(owner.id); // nicknames only
    await env.api().get(`/groups/friends/${g.id}/members`).set(bearer(stranger)).expect(404);
    await board(stranger, "friends", g.id).expect(404);

    const mine = await env.api().get("/me/groups").set(bearer(friend)).expect(200);
    expect(mine.body.groups).toEqual([expect.objectContaining({ type: "friends", id: g.id, name: "Tiny Crew", members: 2, owner: false })]);
  });

  it("cannot be bigger than the configured limit, and a student can be in only 10", async () => {
    const s = await student();
    await env.api().post("/groups").set(bearer(s)).send({ name: "Huge", exam: "UTME", maxSize: 500 }).expect(400); // default limit is 50
    for (let i = 0; i < 10; i++) await env.api().post("/groups").set(bearer(s)).send({ name: `Group ${i}`, exam: "UTME" }).expect(201);
    const eleventh = await env.api().post("/groups").set(bearer(s)).send({ name: "One too many", exam: "UTME" }).expect(409);
    expect(eleventh.body.error).toBe("too_many_groups");
  });

  it("have no chat: nothing in the API lets members write to each other", async () => {
    const owner = await student();
    const g = await newGroup(owner);
    for (const path of ["messages", "chat", "comments"]) await env.api().post(`/groups/friends/${g.id}/${path}`).set(bearer(owner)).send({ text: "hi" }).expect(404);
  });

  it("a child waiting for a parent cannot make or join groups", async () => {
    const owner = await student();
    const g = await newGroup(owner);
    const child = await registerStudent(env, { dob: "2012-03-01" });
    await env.api().post("/groups").set(bearer(child)).send({ name: "Kids", exam: "UTME" }).expect(403);
    await joinGroup(child, g.code).expect(403);
  });

  it("the owner renames, removes members, and ownership passes on when they leave", async () => {
    const owner = await student();
    const m1 = await student();
    const m2 = await student();
    const g = await newGroup(owner);
    await joinGroup(m1, g.code).expect(200);
    env.clock.advance(60_000);
    await joinGroup(m2, g.code).expect(200);
    await env.api().put(`/groups/${g.id}`).set(bearer(m1)).send({ name: "Hijacked" }).expect(403);
    await env.api().put(`/groups/${g.id}`).set(bearer(owner)).send({ name: "Renamed" }).expect(200);
    await env.api().delete(`/groups/${g.id}/members/${m2.id}`).set(bearer(m1)).expect(403);
    await env.api().delete(`/groups/${g.id}/members/${m2.id}`).set(bearer(owner)).expect(200);
    await env.api().get(`/groups/friends/${g.id}/members`).set(bearer(m2)).expect(404); // removed members lose access

    await env.api().post(`/groups/${g.id}/leave`).set(bearer(owner)).expect(200);
    const mine = await env.api().get("/me/groups").set(bearer(m1)).expect(200);
    expect(mine.body.groups[0]).toMatchObject({ id: g.id, name: "Renamed", owner: true, members: 1 });
    await env.api().post(`/groups/${g.id}/leave`).set(bearer(m1)).expect(200);
    await env.api().get(`/groups/friends/${g.id}/members`).set(bearer(m1)).expect(404); // an empty group is closed
  });

  it("the group's admin chooses the boards; questions-correct is off until switched on", async () => {
    const owner = await student();
    const m = await student();
    const g = await newGroup(owner);
    await joinGroup(m, g.code).expect(200);
    const off = await board(owner, "friends", g.id, "correct").expect(400);
    expect(off.body.error).toBe("board_off");
    await board(owner, "friends", g.id, "improved").expect(200);
    await env.api().put(`/groups/friends/${g.id}/boards`).set(bearer(m)).send({ boards: ["correct"] }).expect(403);
    await env.api().put(`/groups/friends/${g.id}/boards`).set(bearer(owner)).send({ boards: ["consistency", "correct"] }).expect(200);
    await board(owner, "friends", g.id, "correct").expect(200);
    await board(owner, "friends", g.id, "improved").expect(400);
    await env.api().put(`/groups/friends/${g.id}/boards`).set(bearer(owner)).send({ boards: [] }).expect(400);
  });
});

// ------------------------------------------------------------------ leaderboards

describe("leaderboards", () => {
  it("rank active days (consistency), questions correct and improvement, from first attempts only", async () => {
    const owner = await student({ nickname: "BoardOwner" });
    const a = await student({ nickname: "BoardAlpha" });
    const b = await student({ nickname: "BoardBravo" });
    const z = await student({ nickname: "BoardZero" });
    const g = await newGroup(owner);
    for (const s of [a, b, z]) await joinGroup(s, g.code).expect(200);
    await env.api().put(`/groups/friends/${g.id}/boards`).set(bearer(owner)).send({ boards: ["improved", "consistency", "correct"] }).expect(200);

    // alpha: three drills over two days. bravo: one drill. zero: gets everything wrong. owner: nothing.
    await drill(a);
    await drill(a);
    env.clock.advance(DAY);
    await drill(a);
    await drill(b);
    await drill(z, "wrong");
    env.clock.set(new Date(BASE_TIME));

    const days = await board(a, "friends", g.id, "consistency").expect(200);
    expect(days.body).toMatchObject({ measure: "consistency", unit: "active_days", period: { name: "week", from: "2026-10-05", to: "2026-10-12" } });
    expect(days.body.entries.map((e: { nickname: string; rank: number; value: number }) => [e.nickname, e.rank, e.value])).toEqual([
      ["BoardAlpha", 1, 2],
      ["BoardBravo", 2, 1],
      ["BoardZero", 2, 1], // a day of practice counts however it went
    ]);
    expect(days.body.you).toEqual({ rank: 1, value: 2 });
    expect(days.body.entries[0].you).toBe(true);
    expect(days.body.entries.every((e: Record<string, unknown>) => Object.keys(e).sort().join() === "nickname,rank,value,you")).toBe(true); // nothing but nickname and numbers

    const right = await board(b, "friends", g.id, "correct").expect(200);
    expect(nicknames(right)).toEqual(["BoardAlpha", "BoardBravo"]); // zero correct answers is not ranked
    expect(right.body.entries[0].value).toBeGreaterThan(right.body.entries[1].value);
    expect(right.body.you.rank).toBe(2);

    const none = await board(owner, "friends", g.id, "consistency").expect(200);
    expect(none.body.you).toBeNull();
  });

  it("most improved compares the newest eligible test with the one before it", async () => {
    const owner = await student();
    const climber = await student({ nickname: "BoardClimber" });
    const flat = await student({ nickname: "BoardFlat" });
    const g = await newGroup(owner);
    await joinGroup(climber, g.code).expect(200);
    await joinGroup(flat, g.code).expect(200);
    await diagnostic(climber, "wrong");
    await diagnostic(flat, "correct");
    env.clock.advance(DAY);
    await diagnostic(climber, "correct");
    await diagnostic(flat, "correct");
    env.clock.set(new Date(BASE_TIME));
    const r = await board(owner, "friends", g.id, "improved").expect(200);
    expect(r.body.unit).toBe("percent_points");
    expect(nicknames(r)).toEqual(["BoardClimber"]); // no change is not ranked
    expect(r.body.entries[0].value).toBeGreaterThan(50);
  });

  it("a student who steps off the boards, and every other board's own entries, disappear", async () => {
    const owner = await student();
    const shown = await student({ nickname: "BoardShown" });
    const hidden = await student({ nickname: "BoardHidden" });
    const g = await newGroup(owner);
    await joinGroup(shown, g.code).expect(200);
    await joinGroup(hidden, g.code).expect(200);
    await drill(shown);
    await drill(hidden);
    expect(nicknames(await board(owner, "friends", g.id).expect(200)).sort()).toEqual(["BoardHidden", "BoardShown"]);
    await env.api().put("/me/leaderboard-visibility").set(bearer(hidden)).send({ showOnLeaderboards: false }).expect(200);
    const after = await board(owner, "friends", g.id).expect(200);
    expect(nicknames(after)).toEqual(["BoardShown"]);
    const own = await board(hidden, "friends", g.id).expect(200);
    expect(own.body.you).toBeNull();
  });

  it("only the current week, month or season counts", async () => {
    const owner = await student();
    const g = await newGroup(owner);
    await drill(owner);
    expect((await board(owner, "friends", g.id, "consistency", "week").expect(200)).body.entries).toHaveLength(1);
    env.clock.advance(10 * DAY); // the following week, same month
    expect((await board(owner, "friends", g.id, "consistency", "week").expect(200)).body.entries).toHaveLength(0);
    expect((await board(owner, "friends", g.id, "consistency", "month").expect(200)).body.entries).toHaveLength(1);
    env.clock.advance(30 * DAY); // November
    expect((await board(owner, "friends", g.id, "consistency", "month").expect(200)).body.entries).toHaveLength(0);
  });

  it("a season board needs the exam's season dates", async () => {
    const owner = await student();
    const g = await newGroup(owner);
    await drill(owner);
    await env.pg.query("DELETE FROM seasons");
    const missing = await board(owner, "friends", g.id, "consistency", "season").expect(400);
    expect(missing.body.error).toBe("no_season");
    const edition = await env.pg.query<{ id: string }>("SELECT ed.id FROM exam_editions ed JOIN exams e ON e.id = ed.exam_id WHERE e.code = 'UTME' AND ed.active");
    await env.pg.query("INSERT INTO seasons (exam_edition_id, starts_on, ends_on) VALUES ($1,'2026-09-01','2027-04-30')", [edition.rows[0]!.id]);
    const ok = await board(owner, "friends", g.id, "consistency", "season").expect(200);
    expect(ok.body.period).toEqual({ name: "season", from: "2026-09-01", to: "2027-05-01" });
    expect(ok.body.entries.length).toBeGreaterThan(0);
  });

  it("the national board shows nicknames and numbers only, and respects who stepped off", async () => {
    const on = await student({ nickname: "NationalOn" });
    const off = await student({ nickname: "NationalOff" });
    await drill(on);
    await drill(off);
    await env.api().put("/me/leaderboard-visibility").set(bearer(off)).send({ showOnLeaderboards: false }).expect(200);
    const r = await env.api().get("/leaderboards/national").query({ exam: "UTME", measure: "correct", period: "week" }).set(bearer(on)).expect(200);
    expect(r.body.scope).toBe("national");
    expect(nicknames(r)).toContain("NationalOn");
    expect(nicknames(r)).not.toContain("NationalOff");
    expect(JSON.stringify(r.body)).not.toContain(on.id);
    expect(r.body.you).not.toBeNull();
    await env.api().get("/leaderboards/national").query({ exam: "UTME" }).expect(401);
    await env.api().get("/leaderboards/national").query({ exam: "UTME" }).set(bearer(teacherA)).expect(403); // a student feature
  });
});

// ------------------------------------------------------------------ class and school boards

describe("class and school boards", () => {
  async function seatedClass(tag: string) {
    const sharing = await student({ nickname: `${tag}Shares`, school: schoolA });
    const sharing2 = await student({ nickname: `${tag}SharesToo`, school: schoolA });
    const quiet = await student({ nickname: `${tag}Quiet`, school: schoolA });
    const klass = (await env.api().post("/classes").set(bearer(teacherA)).send({ name: "SS3 Board", exam: "UTME" }).expect(201)).body.id as string;
    const code = (await env.api().post(`/classes/${klass}/invite`).set(bearer(teacherA)).expect(200)).body.code;
    for (const s of [sharing, sharing2, quiet]) await env.api().post("/classes/join").set(bearer(s)).send({ code }).expect(200);
    for (const s of [sharing, sharing2]) await env.api().post("/me/school-sharing").set(bearer(s)).expect(200);
    await env.api().post("/school/seats").set(bearer(adminA)).send({ studentIds: [sharing.id, sharing2.id] }).expect(201);
    return { klass, sharing, sharing2, quiet };
  }

  it("classmates see each other; the teacher sees only students who share results with the school", async () => {
    const { klass, sharing, sharing2, quiet } = await seatedClass("Cl1");
    await drill(sharing);
    await drill(sharing2);
    await drill(quiet);
    const asStudent = await board(quiet, "class", klass).expect(200);
    expect(nicknames(asStudent).sort()).toEqual(["Cl1Quiet", "Cl1Shares", "Cl1SharesToo"]);
    const asTeacher = await board(teacherA, "class", klass).expect(200);
    expect(nicknames(asTeacher).sort()).toEqual(["Cl1Shares", "Cl1SharesToo"]);
    expect(asTeacher.body.you).toBeNull();
    const asAdmin = await board(adminA, "class", klass).expect(200);
    expect(nicknames(asAdmin).sort()).toEqual(["Cl1Shares", "Cl1SharesToo"]);
    // the other school's staff and unrelated students cannot look
    await board(adminB, "class", klass).expect(404);
    await board(await student(), "class", klass).expect(404);
  });

  it("the teacher chooses the class boards and sets a goal that fills as the class practises", async () => {
    const { klass, sharing, quiet } = await seatedClass("Cl2");
    await env.api().put(`/groups/class/${klass}/boards`).set(bearer(quiet)).send({ boards: ["correct"] }).expect(403);
    await env.api().put(`/groups/class/${klass}/boards`).set(bearer(teacherA)).send({ boards: ["correct", "consistency"] }).expect(200);
    await board(sharing, "class", klass, "correct").expect(200);
    await board(sharing, "class", klass, "improved").expect(400);

    await env.api().post(`/groups/class/${klass}/goals`).set(bearer(quiet)).send({ title: "Nope", targetQuestions: 20, endsOn: "2026-10-16" }).expect(403);
    const goal = await env.api().post(`/groups/class/${klass}/goals`).set(bearer(teacherA)).send({ title: "20 questions this week", targetQuestions: 20, endsOn: "2026-10-16" }).expect(201);
    expect(goal.body).toMatchObject({ title: "20 questions this week", done: 0, target: 20, percent: 0, achieved: false });
    await drill(sharing);
    await drill(quiet);
    const goals = await env.api().get(`/groups/class/${klass}/goals`).set(bearer(teacherA)).expect(200);
    expect(goals.body.goals[0].done).toBe(5); // the teacher's count covers only students who share results
    const own = await env.api().get(`/groups/class/${klass}/goals`).set(bearer(quiet)).expect(200);
    expect(own.body.goals[0].done).toBe(10); // classmates see the whole class
    expect(own.body.goals[0].percent).toBe(50);
  });

  it("the school board needs a licence, a seat and agreement to share", async () => {
    const { sharing, sharing2, quiet } = await seatedClass("Cl3");
    await drill(sharing);
    await drill(sharing2);
    await drill(quiet);
    const q = { exam: "UTME", measure: "consistency", period: "week" };
    const mine = await env.api().get("/leaderboards/school").query(q).set(bearer(sharing)).expect(200);
    expect(mine.body.scope).toBe("school");
    // the board is the whole school: every seated pupil who shares, from any class
    expect(nicknames(mine)).toEqual(expect.arrayContaining(["Cl3Shares", "Cl3SharesToo"]));
    expect(nicknames(mine)).not.toContain("Cl3Quiet");
    await env.api().get("/leaderboards/school").query(q).set(bearer(quiet)).expect(403); // no seat
    const loner = await student();
    await env.api().get("/leaderboards/school").query(q).set(bearer(loner)).expect(403); // no school at all
    const staff = await env.api().get("/leaderboards/school").query(q).set(bearer(adminA)).expect(200);
    expect(nicknames(staff)).toEqual(expect.arrayContaining(["Cl3Shares", "Cl3SharesToo"]));
    expect(nicknames(staff)).not.toContain("Cl3Quiet");
    await env.api().get("/leaderboards/school").query({ ...q, schoolId: schoolA }).set(bearer(adminB)).expect(403);
  });

  it("a class challenge has its own board of finished scores", async () => {
    const { klass, sharing, sharing2, quiet } = await seatedClass("Cl4");
    const due = new Date(BASE_TIME.getTime() + 3 * DAY).toISOString();
    const a = await env.api().post(`/classes/${klass}/assignments`).set(bearer(teacherA)).send({ title: "Friday challenge", kind: "challenge", subject: "english", count: 5, dueAt: due }).expect(201);
    const run = async (s: Account, mode: "correct" | "wrong") => {
      const started = await env.api().post(`/me/assignments/${a.body.id}/start`).set(bearer(s)).expect(201);
      await answerAll(env, s, started.body.session.id, mode);
      await env.api().post(`/sessions/${started.body.session.id}/submit`).set(bearer(s)).send({}).expect(200);
    };
    await run(sharing, "correct");
    await run(sharing2, "wrong");
    await run(quiet, "correct");
    const b = await env.api().get(`/groups/class/${klass}/assignments/${a.body.id}/board`).set(bearer(sharing2)).expect(200);
    expect(b.body.entries.map((e: { nickname: string; percent: number; rank: number }) => [e.nickname, e.percent, e.rank])).toEqual([
      ["Cl4Quiet", 100, 1],
      ["Cl4Shares", 100, 1],
      ["Cl4SharesToo", 0, 3],
    ]);
    const t = await env.api().get(`/groups/class/${klass}/assignments/${a.body.id}/board`).set(bearer(teacherA)).expect(200);
    expect(t.body.entries.map((e: { nickname: string }) => e.nickname)).toEqual(["Cl4Shares", "Cl4SharesToo"]);
  });
});

// ------------------------------------------------------------------ goals and challenges for friends

describe("friend group goals and challenges", () => {
  it("a goal fills as members answer first-attempt questions", async () => {
    const owner = await student();
    const m = await student();
    const g = await newGroup(owner);
    await joinGroup(m, g.code).expect(200);
    await env.api().post(`/groups/friends/${g.id}/goals`).set(bearer(m)).send({ title: "Nope", targetQuestions: 20, endsOn: "2026-10-16" }).expect(403);
    await env.api().post(`/groups/friends/${g.id}/goals`).set(bearer(owner)).send({ title: "Backwards", targetQuestions: 20, startsOn: "2026-10-16", endsOn: "2026-10-10" }).expect(400);
    await env.api().post(`/groups/friends/${g.id}/goals`).set(bearer(owner)).send({ title: "Tiny", targetQuestions: 3, endsOn: "2026-10-16" }).expect(400); // 10 is the least
    const created = await env.api().post(`/groups/friends/${g.id}/goals`).set(bearer(owner)).send({ title: "10 questions", targetQuestions: 10, endsOn: "2026-10-16" }).expect(201);
    await drill(owner);
    expect((await env.api().get(`/groups/friends/${g.id}/goals`).set(bearer(m)).expect(200)).body.goals[0]).toMatchObject({ done: 5, percent: 50, achieved: false });
    await drill(m);
    const full = (await env.api().get(`/groups/friends/${g.id}/goals`).set(bearer(m)).expect(200)).body.goals[0];
    expect(full).toMatchObject({ done: 10, percent: 100, achieved: true, members: 2 });
    await env.api().post(`/groups/friends/${g.id}/goals/${created.body.id}/cancel`).set(bearer(owner)).expect(200);
    expect((await env.api().get(`/groups/friends/${g.id}/goals`).set(bearer(m)).expect(200)).body.goals[0].cancelled).toBe(true);
  });

  it("everyone takes the same questions by a deadline and a board ranks the scores", async () => {
    const owner = await student({ nickname: "ChallOwner" });
    const m = await student({ nickname: "ChallMember" });
    const stranger = await student();
    const g = await newGroup(owner);
    await joinGroup(m, g.code).expect(200);
    const due = new Date(BASE_TIME.getTime() + 2 * DAY).toISOString();
    await env.api().post(`/groups/friends/${g.id}/challenges`).set(bearer(m)).send({ title: "Nope", subject: "english", count: 5, dueAt: due }).expect(403);
    await env.api().post(`/groups/friends/${g.id}/challenges`).set(bearer(owner)).send({ title: "Past", subject: "english", count: 5, dueAt: new Date(BASE_TIME.getTime() - DAY).toISOString() }).expect(400);
    const c = await env.api().post(`/groups/friends/${g.id}/challenges`).set(bearer(owner)).send({ title: "English sprint", subject: "english", count: 5, dueAt: due }).expect(201);
    expect(c.body.questions).toBe(5);

    await env.api().post(`/me/challenges/${c.body.id}/start`).set(bearer(stranger)).expect(404);
    const sa = await env.api().post(`/me/challenges/${c.body.id}/start`).set(bearer(owner)).expect(200);
    const sb = await env.api().post(`/me/challenges/${c.body.id}/start`).set(bearer(m)).expect(200);
    const qs = async (id: string) => (await env.pg.query<{ question_id: string }>("SELECT question_id FROM session_questions WHERE session_id = $1 ORDER BY question_id", [id])).rows.map((r) => r.question_id);
    expect(await qs(sa.body.session.id)).toEqual(await qs(sb.body.session.id)); // identical question sets
    await answerAll(env, owner, sa.body.session.id, 0.6);
    await env.api().post(`/sessions/${sa.body.session.id}/submit`).set(bearer(owner)).send({}).expect(200);
    await answerAll(env, m, sb.body.session.id, "correct");
    await env.api().post(`/sessions/${sb.body.session.id}/submit`).set(bearer(m)).send({}).expect(200);

    const b = await env.api().get(`/groups/friends/${g.id}/challenges/${c.body.id}/board`).set(bearer(owner)).expect(200);
    expect(b.body.entries.map((e: { nickname: string; percent: number; rank: number; you: boolean }) => [e.nickname, e.percent, e.rank, e.you])).toEqual([
      ["ChallMember", 100, 1, false],
      ["ChallOwner", 60, 2, true],
    ]);
    const list = await env.api().get(`/groups/friends/${g.id}/challenges`).set(bearer(m)).expect(200);
    expect(list.body.challenges[0]).toMatchObject({ title: "English sprint", status: "done", myPercent: 100, finished: 2, members: 2 });
    await env.api().get(`/groups/friends/${g.id}/challenges/${c.body.id}/board`).set(bearer(stranger)).expect(404);

    // after the deadline nobody can start it
    env.clock.advance(3 * DAY);
    const late = await env.api().post(`/me/challenges/${c.body.id}/start`).set(bearer(m)).expect(409);
    expect(late.body.error).toBe("challenge_closed");
  });

  it("a cancelled challenge cannot be started", async () => {
    const owner = await student();
    const g = await newGroup(owner);
    const due = new Date(BASE_TIME.getTime() + 2 * DAY).toISOString();
    const c = await env.api().post(`/groups/friends/${g.id}/challenges`).set(bearer(owner)).send({ title: "Cancelled", subject: "english", count: 5, dueAt: due }).expect(201);
    await env.api().post(`/groups/friends/${g.id}/challenges/${c.body.id}/cancel`).set(bearer(owner)).expect(200);
    await env.api().post(`/me/challenges/${c.body.id}/start`).set(bearer(owner)).expect(404);
  });
});

// ------------------------------------------------------------------ safety

describe("rewards and ranking never touch the prediction", () => {
  it("XP, streaks and badges do not change the predicted score inputs", async () => {
    const s = await student();
    await diagnostic(s, 0.5);
    const before = (await env.api().get("/me/report").query({ exam: "UTME" }).set(bearer(s))).body;
    await giveXp(s.id, 500, "pred-1");
    await drill(s);
    const after = (await env.api().get("/me/report").query({ exam: "UTME" }).set(bearer(s))).body;
    expect(after.forecast ?? null).toEqual(before.forecast ?? null);
  });
});
