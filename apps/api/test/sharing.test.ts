import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Account, TestEnv, answerAll, bearer, correctPositions, createTestEnv, e164, grantPlan, loginWithOtp, registerStudent, seedBank, uniquePhone } from "./helpers";
import { ReferralService } from "../src/modules/sharing/referral.service";
import { EntitlementService } from "../src/modules/billing/entitlement.service";

vi.setConfig({ testTimeout: 60_000 });
const BASE_TIME = new Date("2026-10-09T09:00:00Z");
const DAY = 86_400_000;
const examsBody = { exams: [{ exam: "UTME", subjects: ["english", "mathematics", "physics", "chemistry"], primary: true }] };

let env: TestEnv;

beforeAll(async () => {
  env = await createTestEnv();
  await seedBank(env, { english: 80, mathematics: 60, physics: 60, chemistry: 60 });
}, 240_000);
afterAll(() => env.close());
beforeEach(() => {
  env.rates.reset();
  env.clock.set(new Date(BASE_TIME));
});

// ------------------------------------------------------------------ helpers

/** The picture comes back as bytes; read it as text. */
const svgText = (res: { body: unknown; text?: string }) => (Buffer.isBuffer(res.body) ? res.body.toString("utf8") : String(res.text ?? ""));

async function student(o: { nickname?: string; referralCode?: string; dob?: string; noPlan?: boolean } = {}): Promise<Account & { status: string }> {
  const s = await registerStudent(env, { dob: o.dob ?? "2000-01-01", nickname: o.nickname, referralCode: o.referralCode });
  await env.api().put("/me/exams").set(bearer(s)).send(examsBody).expect(200);
  if (s.status === "active" && !o.noPlan) await grantPlan(env, s.id);
  return s;
}
async function drill(s: Account, mode: "correct" | "wrong" | number = "correct", count = 5) {
  const r = await env.api().post("/sessions").set(bearer(s)).send({ kind: "drill", exam: "UTME", subjects: ["english"], count }).expect(201);
  const id = r.body.session.id as string;
  await answerAll(env, s, id, mode);
  const done = await env.api().post(`/sessions/${id}/submit`).set(bearer(s)).send({}).expect(200);
  return { id, body: done.body };
}
async function diagnostic(s: Account) {
  const r = await env.api().post("/sessions").set(bearer(s)).send({ kind: "diagnostic", exam: "UTME" }).expect(201);
  await answerAll(env, s, r.body.session.id, "correct");
  await env.api().post(`/sessions/${r.body.session.id}/submit`).set(bearer(s)).send({}).expect(200);
}
async function myCode(s: Account): Promise<string> {
  return (await env.api().get("/me/referrals").set(bearer(s)).expect(200)).body.code;
}
async function referral(referredId: string) {
  return (await env.pg.query<{ status: string; reward_days: number | null; fraud_flags: string[]; referrer_id: string; via: string }>("SELECT status, reward_days, fraud_flags, referrer_id, via FROM referrals WHERE referred_id = $1", [referredId])).rows[0];
}
const rewardsFor = async (id: string) => (await env.pg.query<{ expires_at: Date; starts_at: Date }>("SELECT starts_at, expires_at FROM subscriptions WHERE user_id = $1 AND source = 'referral'", [id])).rows;
async function makeParent(child: Account): Promise<Account> {
  const phone = uniquePhone();
  const nickname = `Parent${Math.random().toString(36).slice(2, 8)}`;
  const u = await env.pg.query<{ id: string }>("INSERT INTO users (phone, nickname, status) VALUES ($1,$2,'active') RETURNING id", [e164(phone), nickname]);
  await env.pg.query("INSERT INTO user_roles (user_id, role, verified_at) VALUES ($1,'parent', now())", [u.rows[0]!.id]);
  await env.pg.query("INSERT INTO parent_links (parent_id, student_id, status, method) VALUES ($1,$2,'active','invite_code')", [u.rows[0]!.id, child.id]);
  return loginWithOtp(env, phone, u.rows[0]!.id, nickname);
}
/** A real user row to stand in as an earlier referred friend. */
async function ghost(): Promise<string> {
  const r = await env.pg.query<{ id: string }>("INSERT INTO users (phone, nickname, status) VALUES ($1,$2,'active') RETURNING id", [e164(uniquePhone()), `Ghost${Math.random().toString(36).slice(2, 9)}`]);
  return r.rows[0]!.id;
}

// ------------------------------------------------------------------ share cards

describe("share cards", () => {
  it("hold the nickname and only the fields the student ticked", async () => {
    const s = await student({ nickname: "CardNick" });
    await env.pg.query("UPDATE users SET real_name = 'Chidinma Okafor' WHERE id = $1", [s.id]);
    const schools = await env.pg.query<{ id: string }>("INSERT INTO schools (name, status) VALUES ('Secret Grammar School','active') RETURNING id");
    await env.pg.query("UPDATE student_profiles SET school_id = $2 WHERE user_id = $1", [s.id, schools.rows[0]!.id]);
    const d = await drill(s);

    const withScore = await env.api().post("/share-cards").set(bearer(s)).send({ kind: "drill_score", sessionId: d.id, fields: ["score"] }).expect(201);
    expect(withScore.body.card).toMatchObject({ kind: "drill_score", name: "CardNick", brandLine: "A1 Squad", fields: { score: "5/5" } });
    expect(JSON.stringify(withScore.body)).not.toMatch(/Okafor|Chidinma|Secret Grammar/);
    expect(withScore.body.shareText).toBe("I scored 5/5 on A1 Squad.");
    expect(Object.keys(withScore.body.images).sort()).toEqual(["instagram_story", "tiktok", "whatsapp_status"]);

    // nothing ticked: the score is not on the card, the picture or the caption
    const bare = await env.api().post("/share-cards").set(bearer(s)).send({ kind: "drill_score", sessionId: d.id }).expect(201);
    expect(bare.body.card.fields).toEqual({});
    expect(bare.body.shareText).not.toContain("5/5");
    const bareImage = await env.api().get(bare.body.images.tiktok).set(bearer(s)).expect(200);
    expect(svgText(bareImage)).not.toContain("5/5");
    expect(svgText(bareImage)).toContain("CardNick");
  });

  it("are drawn 9:16 in the brand colours, for each app", async () => {
    const s = await student();
    const d = await drill(s);
    const card = await env.api().post("/share-cards").set(bearer(s)).send({ kind: "drill_score", sessionId: d.id, fields: ["score"] }).expect(201);
    for (const target of ["whatsapp_status", "instagram_story", "tiktok"]) {
      const img = await env.api().get(`/share-cards/${card.body.id}/image`).query({ target }).set(bearer(s)).expect(200);
      expect(img.headers["content-type"]).toContain("image/svg+xml");
      expect(svgText(img)).toContain('width="1080" height="1920"');
      expect(svgText(img)).toContain("5/5");
      expect(svgText(img)).toContain("A1 Squad");
    }
    await env.api().get(`/share-cards/${card.body.id}/image`).query({ target: "facebook" }).set(bearer(s)).expect(400);
  });

  it("are private to the student who made them", async () => {
    const a = await student();
    const b = await student();
    const d = await drill(a);
    const card = await env.api().post("/share-cards").set(bearer(a)).send({ kind: "drill_score", sessionId: d.id, fields: ["score"] }).expect(201);
    await env.api().get(`/share-cards/${card.body.id}/image`).set(bearer(b)).expect(404);
    await env.api().get(`/share-cards/${card.body.id}/image`).expect(401);
    await env.api().post("/share-cards").set(bearer(b)).send({ kind: "drill_score", sessionId: d.id, fields: ["score"] }).expect(404); // not their session
  });

  it("need something real to share: a finished practice, two mocks, a streak or a badge", async () => {
    const s = await student();
    const open = await env.api().post("/sessions").set(bearer(s)).send({ kind: "drill", exam: "UTME", subjects: ["english"], count: 5 }).expect(201);
    expect((await env.api().post("/share-cards").set(bearer(s)).send({ kind: "drill_score", sessionId: open.body.session.id, fields: ["score"] }).expect(409)).body.error).toBe("session_not_finished");
    await env.api().post("/share-cards").set(bearer(s)).send({ kind: "drill_score", fields: ["score"] }).expect(400);
    expect((await env.api().post("/share-cards").set(bearer(s)).send({ kind: "mock_improvement", fields: ["improvement"] }).expect(409)).body.error).toBe("nothing_to_share");
    expect((await env.api().post("/share-cards").set(bearer(s)).send({ kind: "streak_milestone", fields: ["streak"] }).expect(409)).body.error).toBe("no_streak_yet");
    expect((await env.api().post("/share-cards").set(bearer(s)).send({ kind: "badge", fields: ["badge_name"] }).expect(409)).body.error).toBe("no_badge");
    await env.api().post("/share-cards").set(bearer(s)).send({ kind: "wallpaper", fields: [] }).expect(400);
  });

  it("can show a badge and a streak once earned", async () => {
    const s = await student();
    await drill(s);
    const badge = await env.api().post("/share-cards").set(bearer(s)).send({ kind: "badge", fields: ["badge_name"] }).expect(201);
    expect(badge.body.card.fields.badge_name).toBe("Warm-up");
    env.clock.advance(DAY);
    await drill(s);
    env.clock.advance(DAY);
    await drill(s);
    const streak = await env.api().post("/share-cards").set(bearer(s)).send({ kind: "streak_milestone", fields: ["streak"] }).expect(201);
    expect(streak.body.card.fields.streak).toBe(3);
    expect(streak.body.shareText).toContain("3 days");
  });

  it("are not available to a child whose parent has not confirmed the account", async () => {
    const child = await student({ dob: "2012-03-01" });
    expect(child.status).toBe("pending_consent");
    const r = await env.api().post("/share-cards").set(bearer(child)).send({ kind: "streak_milestone", fields: ["streak"] }).expect(403);
    expect(r.body.error).toBe("forbidden");
    await env.api().post("/challenges").set(bearer(child)).send({ exam: "UTME", subject: "english" }).expect(403);
    // once the parent confirms, sharing opens
    const parent = await makeParent(child);
    await env.api().post(`/parent/children/${child.id}/consent`).set(bearer(parent)).send({ allowParentReports: true }).expect(200);
    await grantPlan(env, child.id);
    const d = await drill(child);
    await env.api().post("/share-cards").set(bearer(child)).send({ kind: "drill_score", sessionId: d.id, fields: ["score"] }).expect(201);
  });
});

async function startDrill(s: Account) {
  return (await env.api().post("/sessions").set(bearer(s)).send({ kind: "drill", exam: "UTME", subjects: ["english"], count: 5 }).expect(201)).body.session.id as string;
}

// ------------------------------------------------------------------ challenge links

describe("challenge links", () => {
  async function made(s: Account, o: { showScore?: boolean; mode?: "correct" | "wrong" | number } = {}) {
    const d = await drill(s, o.mode ?? "correct");
    const r = await env.api().post("/challenges").set(bearer(s)).send({ sessionId: d.id, showScore: o.showScore ?? true }).expect(201);
    const token = (r.body.url as string).split("/c/")[1]!;
    return { ...r.body, token } as { id: string; url: string; token: string; questions: number; showScore: boolean };
  }
  const play = (token: string) => env.api().post(`/public/challenges/${token}/plays`);
  async function answerPlay(token: string, p: { playId: string; playToken: string; questions: { questionId: string; options: string[] }[] }, rightFraction: number) {
    // the key is read from the database, as the test's stand-in for knowing the answers
    const answers = [];
    for (const [i, q] of p.questions.entries()) {
      const row = await env.pg.query<{ options: string[]; correct_index: number }>("SELECT v.options, v.correct_index FROM question_versions v WHERE v.question_id = $1 AND v.status = 'approved'", [q.questionId]);
      const correctText = row.rows[0]!.options[row.rows[0]!.correct_index];
      const right = q.options.indexOf(correctText!);
      const wrong = (right + 1) % q.options.length;
      answers.push({ questionId: q.questionId, selectedPosition: i < Math.round(rightFraction * p.questions.length) ? right : wrong });
    }
    return env.api().post(`/public/challenges/${token}/plays/${p.playId}/submit`).send({ playToken: p.playToken, answers });
  }

  it("anyone can see who made it and play it with no account", async () => {
    const s = await student({ nickname: "Challenger1" });
    const c = await made(s, { showScore: true });
    expect(c.url).toBe(`http://localhost:3001/c/${c.token}`);
    expect(c.questions).toBe(5);
    const preview = await env.api().get(`/public/challenges/${c.token}`).expect(200);
    expect(preview.body).toMatchObject({ challenger: { nickname: "Challenger1", percent: 100 }, questions: 5, exam: "UTME", played: 0 });
    expect(JSON.stringify(preview.body)).not.toContain(s.id);

    const started = await play(c.token).expect(201);
    expect(started.body.questions).toHaveLength(5);
    expect(JSON.stringify(started.body)).not.toMatch(/correct|worked_solution|explanation/i); // no answer key goes out
    expect(started.body.playToken.length).toBeGreaterThan(20);

    const result = await answerPlay(c.token, started.body, 0.6).then((r) => r);
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ correct: 3, total: 5, percent: 60, outcome: "they_won", challenger: "Challenger1", challengerPercent: 100 });
    expect(result.body.review).toHaveLength(5);
    expect(result.body.review.filter((r: { correct: boolean }) => r.correct)).toHaveLength(3);
    expect(result.body.join.referralCode).toBe(await myCode(s));
  });

  it("the challenger's score is shown only if they chose to show it", async () => {
    const s = await student();
    const hidden = await made(s, { showScore: false });
    expect(hidden.showScore).toBe(false);
    const preview = await env.api().get(`/public/challenges/${hidden.token}`).expect(200);
    expect(preview.body.challenger.percent).toBeNull();
    const started = await play(hidden.token).expect(201);
    const result = await answerPlay(hidden.token, started.body, 1);
    expect(result.body).toMatchObject({ percent: 100, challengerPercent: null, outcome: null });
  });

  it("a result is marked on the server, once, with the right play token", async () => {
    const s = await student();
    const c = await made(s);
    const started = (await play(c.token).expect(201)).body;
    await env.api().post(`/public/challenges/${c.token}/plays/${started.playId}/submit`).send({ playToken: "x".repeat(30), answers: [] }).expect(404);
    const first = await answerPlay(c.token, started, 1);
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ percent: 100, outcome: "tie" });
    const again = await answerPlay(c.token, started, 0);
    expect(again.status).toBe(409);
    expect(again.body.error).toBe("already_submitted");
    // skipping everything scores zero, not an error
    const second = (await play(c.token).expect(201)).body;
    const blank = await env.api().post(`/public/challenges/${c.token}/plays/${second.playId}/submit`).send({ playToken: second.playToken, answers: [] }).expect(200);
    expect(blank.body).toMatchObject({ correct: 0, percent: 0, outcome: "they_won" });
    // a guest cannot claim a play that took too long
    const slow = (await play(c.token).expect(201)).body;
    env.clock.advance(3 * 3_600_000);
    await env.api().post(`/public/challenges/${c.token}/plays/${slow.playId}/submit`).send({ playToken: slow.playToken, answers: [] }).expect(410);
  });

  it("an unknown or expired link is refused, and plays keep no personal data", async () => {
    const s = await student();
    const c = await made(s);
    await env.api().get(`/public/challenges/${"a".repeat(24)}`).expect(404);
    await env.api().get("/public/challenges/short").expect(400);
    await play("b".repeat(24)).expect(404);
    const cols = await env.pg.query<{ column_name: string }>("SELECT column_name FROM information_schema.columns WHERE table_name = 'challenge_plays'");
    const names = cols.rows.map((r) => r.column_name);
    for (const banned of ["ip", "ip_address", "device", "user_agent", "name", "nickname", "phone", "email"]) expect(names).not.toContain(banned);
    env.clock.advance(15 * DAY);
    const gone = await env.api().get(`/public/challenges/${c.token}`).expect(410);
    expect(gone.body.error).toBe("challenge_expired");
  });

  it("the public routes are rate limited by address", async () => {
    const s = await student();
    const c = await made(s);
    let limited = 0;
    for (let i = 0; i < 35; i++) {
      const r = await env.api().get(`/public/challenges/${c.token}`);
      if (r.status === 429) limited++;
    }
    expect(limited).toBeGreaterThan(0);
  });

  it("can be made from a fresh set, with no score for the challenger", async () => {
    const s = await student();
    const r = await env.api().post("/challenges").set(bearer(s)).send({ exam: "UTME", subject: "mathematics", count: 8, title: "Maths dash" }).expect(201);
    expect(r.body).toMatchObject({ title: "Maths dash", questions: 8, showScore: false });
    const preview = await env.api().get(`/public/challenges/${(r.body.url as string).split("/c/")[1]}`).expect(200);
    expect(preview.body.challenger.percent).toBeNull();
    await env.api().post("/challenges").set(bearer(s)).send({ exam: "UTME", subject: "mathematics", count: 3 }).expect(400);
    await env.api().post("/challenges").set(bearer(s)).send({}).expect(400);
    const mine = await env.api().get("/me/challenges").set(bearer(s)).expect(200);
    expect(mine.body.challenges[0]).toMatchObject({ title: "Maths dash", active: true, played: 0, beatYou: null });
  });

  it("a challenge from a practice must be your own, finished, and a drill", async () => {
    const a = await student();
    const b = await student();
    const d = await drill(a);
    await env.api().post("/challenges").set(bearer(b)).send({ sessionId: d.id }).expect(404);
    const open = await startDrill(a);
    expect((await env.api().post("/challenges").set(bearer(a)).send({ sessionId: open }).expect(409)).body.error).toBe("session_not_finished");
    const dg = await env.api().post("/sessions").set(bearer(a)).send({ kind: "diagnostic", exam: "UTME" }).expect(201);
    expect((await env.api().post("/challenges").set(bearer(a)).send({ sessionId: dg.body.session.id }).expect(400)).body.error).toBe("drill_only");
  });

  it("a question pulled for being wrong is never served; too few left closes the challenge", async () => {
    const s = await student();
    const c = await made(s);
    const vs = await env.pg.query<{ id: string }>("SELECT unnest(question_version_ids) AS id FROM challenges WHERE id = $1", [c.id]);
    await env.pg.query("UPDATE question_versions SET status = 'retired', retired_reason = 'withdrawn' WHERE id = $1", [vs.rows[0]!.id]);
    const r = await play(c.token).expect(409);
    expect(r.body.error).toBe("challenge_unavailable");
  });

  it("counts friends who beat the challenger", async () => {
    const s = await student();
    const c = await made(s, { mode: 0.6 });
    const p1 = (await play(c.token).expect(201)).body;
    await answerPlay(c.token, p1, 1);
    const p2 = (await play(c.token).expect(201)).body;
    await answerPlay(c.token, p2, 0.2);
    const mine = await env.api().get("/me/challenges").set(bearer(s)).expect(200);
    expect(mine.body.challenges[0]).toMatchObject({ played: 2, beatYou: 1 });
  });

  it("a share card can carry the challenge link", async () => {
    const s = await student();
    const d = await drill(s);
    const card = await env.api().post("/share-cards").set(bearer(s)).send({ kind: "drill_score", sessionId: d.id, fields: ["score"], withChallenge: true }).expect(201);
    expect(card.body.card.challengeUrl).toMatch(/^http:\/\/localhost:3001\/c\/[\w-]{24}$/);
    expect(card.body.shareText).toContain("Can you beat me?");
    const svg = await env.api().get(card.body.images.whatsapp_status).set(bearer(s)).expect(200);
    expect(svgText(svg)).toContain("Can you beat me?");
    const token = card.body.card.challengeUrl.split("/c/")[1];
    const preview = await env.api().get(`/public/challenges/${token}`).expect(200);
    expect(preview.body.challenger.percent).toBe(100); // the score was ticked for the card
    // a mock score cannot carry one
    await env.api().post("/share-cards").set(bearer(s)).send({ kind: "badge", fields: [], withChallenge: true }).expect(400);
  });
});

// ------------------------------------------------------------------ claiming a guest play

describe("claiming a challenge result after sign-up", () => {
  it("credits the challenger as the inviter, once, and only for a brand-new account", async () => {
    const challenger = await student({ nickname: "ClaimFrom" });
    const d = await drill(challenger);
    const link = (await env.api().post("/challenges").set(bearer(challenger)).send({ sessionId: d.id, showScore: true }).expect(201)).body;
    const token = (link.url as string).split("/c/")[1];
    const guest = (await env.api().post(`/public/challenges/${token}/plays`).expect(201)).body;
    // not finished yet
    const newcomer = await student({ nickname: "ClaimTo" });
    await env.api().post(`/public/challenges/${token}/claim`).set(bearer(newcomer)).send({ playId: guest.playId, playToken: guest.playToken }).expect(409);
    await env.api().post(`/public/challenges/${token}/plays/${guest.playId}/submit`).send({ playToken: guest.playToken, answers: [] }).expect(200);

    const claimed = await env.api().post(`/public/challenges/${token}/claim`).set(bearer(newcomer)).send({ playId: guest.playId, playToken: guest.playToken }).expect(200);
    expect(claimed.body).toMatchObject({ claimed: true, attributed: true, percent: 0, outcome: "they_won" });
    expect(await referral(newcomer.id)).toMatchObject({ referrer_id: challenger.id, via: "challenge", status: "signed_up" });
    const profile = await env.pg.query<{ joined_via: string; referred_by: string }>("SELECT joined_via, referred_by FROM student_profiles WHERE user_id = $1", [newcomer.id]);
    expect(profile.rows[0]).toMatchObject({ joined_via: "challenge", referred_by: challenger.id });

    // claiming again changes nothing; somebody else cannot take the result
    const again = await env.api().post(`/public/challenges/${token}/claim`).set(bearer(newcomer)).send({ playId: guest.playId, playToken: guest.playToken }).expect(200);
    expect(again.body.attributed).toBe(false);
    const other = await student();
    const stolen = await env.api().post(`/public/challenges/${token}/claim`).set(bearer(other)).send({ playId: guest.playId, playToken: guest.playToken }).expect(409);
    expect(stolen.body.error).toBe("already_claimed");
    await env.api().post(`/public/challenges/${token}/claim`).send({ playId: guest.playId, playToken: guest.playToken }).expect(401);

    // an account made weeks ago is not "brought in" by a challenge
    const old = await student();
    await env.pg.query("UPDATE users SET created_at = $2 WHERE id = $1", [old.id, new Date(BASE_TIME.getTime() - 30 * DAY)]);
    const g2 = (await env.api().post(`/public/challenges/${token}/plays`).expect(201)).body;
    await env.api().post(`/public/challenges/${token}/plays/${g2.playId}/submit`).send({ playToken: g2.playToken, answers: [] }).expect(200);
    const oldClaim = await env.api().post(`/public/challenges/${token}/claim`).set(bearer(old)).send({ playId: g2.playId, playToken: g2.playToken }).expect(200);
    expect(oldClaim.body.attributed).toBe(false);
    expect(await referral(old.id)).toBeUndefined();

    // the challenger cannot invite themselves
    const g3 = (await env.api().post(`/public/challenges/${token}/plays`).expect(201)).body;
    await env.api().post(`/public/challenges/${token}/plays/${g3.playId}/submit`).send({ playToken: g3.playToken, answers: [] }).expect(200);
    const self = await env.api().post(`/public/challenges/${token}/claim`).set(bearer(challenger)).send({ playId: g3.playId, playToken: g3.playToken }).expect(200);
    expect(self.body.attributed).toBe(false);
    expect(await referral(challenger.id)).toBeUndefined();
  });
});

// ------------------------------------------------------------------ referrals

describe("referrals", () => {
  it("every student has a code and link; a public page shows only the inviter's nickname", async () => {
    const a = await student({ nickname: "InviterOne" });
    const me = (await env.api().get("/me/referrals").set(bearer(a)).expect(200)).body;
    expect(me.code).toMatch(/^[A-Z0-9]{6,12}$/);
    expect(me.link).toBe(`http://localhost:3001/r/${me.code}`);
    expect(me.reward).toEqual({ daysPerFriend: 3, monthlyCap: 5 });
    expect(me.thisMonth).toEqual({ rewarded: 0, remaining: 5 });
    const page = await env.api().get(`/r/${me.code}`).expect(200);
    expect(page.body).toMatchObject({ valid: true, inviter: "InviterOne" });
    expect(JSON.stringify(page.body)).not.toContain(a.id);
    const unknown = await env.api().get("/r/NOSUCHCODE").expect(200);
    expect(unknown.body).toMatchObject({ valid: false, inviter: null });
  });

  it("rewards free premium days only after the friend finishes a diagnostic", async () => {
    const inviter = await student();
    const code = await myCode(inviter);
    const friend = await student({ referralCode: code });
    expect(await referral(friend.id)).toMatchObject({ referrer_id: inviter.id, via: "code", status: "signed_up" });

    // a sign-up alone, or practice alone, earns nothing
    await drill(friend);
    expect((await referral(friend.id))!.status).toBe("signed_up");
    expect(await rewardsFor(inviter.id)).toHaveLength(0);

    await diagnostic(friend);
    expect(await referral(friend.id)).toMatchObject({ status: "rewarded", reward_days: 3 });
    const given = await rewardsFor(inviter.id);
    expect(given).toHaveLength(1);
    expect(given[0]!.expires_at.getTime() - given[0]!.starts_at.getTime()).toBe(3 * DAY);

    const me = (await env.api().get("/me/referrals").set(bearer(inviter)).expect(200)).body;
    expect(me).toMatchObject({ daysEarned: 3, thisMonth: { rewarded: 1, remaining: 4 }, totals: { rewarded: 1 } });
    expect(me.friends).toEqual([expect.objectContaining({ nickname: friend.nickname, status: "rewarded", via: "code" })]);

    // the reward is given once, however often it is checked
    await env.app.get(ReferralService).evaluate(friend.id);
    await env.app.get(ReferralService).runDue();
    expect(await rewardsFor(inviter.id)).toHaveLength(1);
  });

  it("the premium days really unlock paid features for the inviter", async () => {
    const inviter = await student({ noPlan: true });
    const friend = await student({ referralCode: await myCode(inviter) });
    const ent = env.app.get(EntitlementService);
    const utme = (await env.pg.query<{ id: string }>("SELECT id FROM exams WHERE code = 'UTME'")).rows[0]!.id;
    expect(await ent.planFor(inviter.id, utme)).toBe("free");
    await diagnostic(friend);
    expect(await ent.planFor(inviter.id, utme)).toBe("weekly");
    env.clock.advance(4 * DAY); // three days is all it lasts
    expect(await ent.planFor(inviter.id, utme)).toBe("free");
  });

  it("an unknown code is ignored at sign-up, never an error", async () => {
    const s = await student({ referralCode: "NOSUCHCD" });
    expect(await referral(s.id)).toBeUndefined();
  });

  it("stops at the monthly cap, and the next month starts fresh", async () => {
    const inviter = await student();
    const code = await myCode(inviter);
    for (let i = 0; i < 5; i++) {
      const g = await ghost();
      await env.pg.query("INSERT INTO referrals (referrer_id, referred_id, status, reward_days, rewarded_at, created_at) VALUES ($1,$2,'rewarded',3,$3,$3)", [inviter.id, g, BASE_TIME]);
    }
    const capped = await student({ referralCode: code });
    await diagnostic(capped);
    expect(await referral(capped.id)).toMatchObject({ status: "rejected", fraud_flags: ["monthly_cap"] });
    expect(await rewardsFor(inviter.id)).toHaveLength(0);
    const me = (await env.api().get("/me/referrals").set(bearer(inviter)).expect(200)).body;
    expect(me.thisMonth).toEqual({ rewarded: 5, remaining: 0 });
    expect(me.friends.find((f: { nickname: string }) => f.nickname === capped.nickname).status).toBe("not_rewarded"); // the reason stays with support

    env.clock.advance(35 * DAY); // into November
    const later = await student({ referralCode: code });
    await diagnostic(later);
    expect((await referral(later.id))!.status).toBe("rewarded");
  });

  it("needs a verified phone on the new account", async () => {
    const inviter = await student();
    const friend = await student({ referralCode: await myCode(inviter) });
    await env.pg.query("UPDATE users SET phone = NULL, email = $2 WHERE id = $1", [friend.id, `nophone-${friend.id}@example.com`]);
    await diagnostic(friend);
    expect(await referral(friend.id)).toMatchObject({ status: "rejected", fraud_flags: ["no_verified_phone"] });
    expect(await rewardsFor(inviter.id)).toHaveLength(0);
  });

  it("waits for a parent to confirm a child, then rewards", async () => {
    const inviter = await student();
    const child = await student({ referralCode: await myCode(inviter), dob: "2012-03-01" });
    expect(child.status).toBe("pending_consent");
    await diagnostic(child); // children can take the diagnostic while waiting
    expect((await referral(child.id))!.status).toBe("signed_up");
    expect(await rewardsFor(inviter.id)).toHaveLength(0);

    const parent = await makeParent(child);
    await env.api().post(`/parent/children/${child.id}/consent`).set(bearer(parent)).send({ allowParentReports: true }).expect(200);
    const swept = await env.app.get(ReferralService).runDue();
    expect(swept.rewarded).toBe(1);
    expect((await referral(child.id))!.status).toBe("rewarded");
  });

  it("closes a referral nobody finished after 90 days", async () => {
    const inviter = await student();
    const friend = await student({ referralCode: await myCode(inviter) });
    env.clock.advance(91 * DAY);
    const swept = await env.app.get(ReferralService).runDue();
    expect(swept.closed).toBeGreaterThanOrEqual(1);
    expect(await referral(friend.id)).toMatchObject({ status: "rejected", fraud_flags: ["expired"] });
  });

  it("is a student feature: no one else gets a code", async () => {
    await env.api().get("/me/referrals").expect(401);
  });

  it("reports sign-ups per existing user for the KPI dashboard", async () => {
    const k = await env.app.get(ReferralService).kpi(new Date(BASE_TIME.getTime() - 400 * DAY), new Date(BASE_TIME.getTime() + 400 * DAY));
    expect(k.referralSignups).toBeGreaterThan(0);
    expect(k.students).toBeGreaterThan(0);
    expect(k.newUsersPerExistingUser).toBeCloseTo(k.referralSignups / k.students, 2);
    expect(k.rewarded).toBeGreaterThan(0);
  });
});
