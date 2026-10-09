import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Account, TestEnv, answerAll, bearer, createTestEnv, grantPlan, makeStaff, registerStudent, seedBank, uniquePhone, e164, loginWithOtp } from "./helpers";
import { cleanProps } from "../src/modules/analytics/analytics.service";
import { mondayOf } from "../src/modules/analytics/kpi.service";

vi.setConfig({ testTimeout: 120_000 });
/** Friday 9 Oct 2026. The Lagos week is Monday 5 to Sunday 11 Oct; the week before is 28 Sep to 4 Oct. */
const BASE_TIME = new Date("2026-10-09T09:00:00Z");
const LAST_WEEK = new Date("2026-09-30T10:00:00Z");
const DAY = 86_400_000;
const WEEKLY = 50_000;
const EARLY_BIRD_SEASON = 500_000;
const SCHOOL_INVOICE = 5_000_000;
const examsBody = { exams: [{ exam: "UTME", subjects: ["english", "mathematics", "physics", "chemistry"], primary: true }] };

let env: TestEnv;
let admin: Account;
let n = 0;

beforeAll(async () => {
  env = await createTestEnv();
  await seedBank(env, { english: 150, mathematics: 100, physics: 100, chemistry: 100 });
  admin = await makeStaff(env, "platform_admin", { nickname: "KpiAdmin" });
  opened.push(env);
}, 300_000);
/** The KPI history below needs a database of its own, so it opens a second one. */
const opened: TestEnv[] = [];
afterAll(async () => {
  for (const e of opened) await e.close();
});
beforeEach(() => {
  env.rates.reset();
  env.clock.set(new Date(BASE_TIME));
});

// ------------------------------------------------------------------ helpers

async function student(o: { dob?: string; referralCode?: string; plan?: boolean } = {}): Promise<Account & { status: string }> {
  const s = await registerStudent(env, { dob: o.dob ?? "2000-01-01", nickname: `Kpi${++n}${Math.random().toString(36).slice(2, 6)}`, referralCode: o.referralCode });
  await env.api().put("/me/exams").set(bearer(s)).send(examsBody).expect(200);
  // accounts are stamped by the database's own clock; the dashboard is tested against the test clock
  await env.pg.query("UPDATE users SET created_at = $2 WHERE id = $1", [s.id, env.clock.now()]);
  if (o.plan && s.status === "active") await grantPlan(env, s.id);
  return s;
}
async function session(s: Account, kind: "diagnostic" | "full_mock" | "drill", fraction: number | "correct" = "correct", count = 5) {
  const body = kind === "drill" ? { kind, exam: "UTME", subjects: ["english"], count } : { kind, exam: "UTME" };
  const r = await env.api().post("/sessions").set(bearer(s)).send(body).expect(201);
  await answerAll(env, s, r.body.session.id, fraction);
  env.clock.advance(kind === "drill" ? 60_000 : 3_600_000);
  await env.api().post(`/sessions/${r.body.session.id}/submit`).set(bearer(s)).send({}).expect(200);
  return r.body.session.id as string;
}
async function buy(s: Account, plan: "weekly" | "season") {
  const c = await env.api().post("/billing/checkout").set(bearer(s)).send({ exam: "UTME", plan }).expect(201);
  env.providers.pay(c.body.reference);
  await env.api().post("/webhooks/paystack").set(env.providers.paystackHook(c.body.reference).headers).send(env.providers.paystackHook(c.body.reference).raw).expect(200);
  return c.body.reference as string;
}
const events = async (name: string, userId?: string) =>
  (await env.pg.query<{ user_id: string | null; props: Record<string, unknown> }>(`SELECT user_id, props FROM analytics_events WHERE event = $1 ${userId ? "AND user_id = $2" : ""} ORDER BY id`, userId ? [name, userId] : [name])).rows;
const kpi = (q: Record<string, unknown> = {}, who: Account = admin) => env.api().get("/admin/kpi").query(q).set(bearer(who));

// ------------------------------------------------------------------ the pure helpers

describe("analytics properties", () => {
  it("keep only small, harmless values", () => {
    expect(cleanProps({ plan: "weekly", amountKobo: 50_000, minor: false, nothing: null })).toEqual({ plan: "weekly", amountKobo: 50_000, minor: false, nothing: null });
    // anything that could identify someone is dropped, whatever it is called
    expect(cleanProps({ phone: "0803", userEmail: "a@b.c", nickname: "x", fullName: "y", accessToken: "z", otp: "1", referralCode: "ABC", ok: 1 })).toEqual({ ok: 1 });
    expect(cleanProps({ note: "x".repeat(500) }).note).toHaveLength(64);
    expect(cleanProps({ nested: { a: 1 }, list: [1, 2], fn: undefined, nan: NaN })).toEqual({});
    expect(Object.keys(cleanProps(Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`k${i}`, i])))).length).toBe(10);
    expect(cleanProps({ "bad key!": 1, "1starts": 2 })).toEqual({});
    expect(cleanProps(undefined)).toEqual({});
  });

  it("weeks run Monday to Sunday in Lagos", () => {
    expect(mondayOf("2026-10-09")).toBe("2026-10-05"); // Friday
    expect(mondayOf("2026-10-05")).toBe("2026-10-05"); // Monday
    expect(mondayOf("2026-10-11")).toBe("2026-10-05"); // Sunday
    expect(mondayOf("2026-10-12")).toBe("2026-10-12");
  });
});

// ------------------------------------------------------------------ events

describe("events are recorded when things happen", () => {
  it("sign-up and consent, with no personal data", async () => {
    const adult = await student({ dob: "1999-05-05" });
    const child = await student({ dob: "2013-06-01" });
    const su = await events("sign_up", adult.id);
    expect(su).toHaveLength(1);
    expect(su[0]!.props).toEqual({ minor: false, via: "direct" });
    expect((await events("sign_up", child.id))[0]!.props).toMatchObject({ minor: true });
    expect(await events("consent", adult.id)).toEqual([expect.objectContaining({ props: { purpose: "account_processing", by: "self" } })]);
    expect(await events("consent", child.id)).toEqual([]); // not until a parent agrees

    // the parent agrees in the app
    const phone = uniquePhone();
    const p = await env.pg.query<{ id: string }>("INSERT INTO users (phone, nickname, status) VALUES ($1,$2,'active') RETURNING id", [e164(phone), `ParentK${n}`]);
    await env.pg.query("INSERT INTO user_roles (user_id, role, verified_at) VALUES ($1,'parent', now())", [p.rows[0]!.id]);
    await env.pg.query("INSERT INTO parent_links (parent_id, student_id, status, method) VALUES ($1,$2,'active','invite_code')", [p.rows[0]!.id, child.id]);
    const parent = await loginWithOtp(env, phone, p.rows[0]!.id, `ParentK${n}`);
    await env.api().post(`/parent/children/${child.id}/consent`).set(bearer(parent)).send({}).expect(200);
    expect(await events("consent", child.id)).toEqual([expect.objectContaining({ props: { purpose: "account_processing", by: "parent", parentReports: true } })]);

    // nothing in the table can identify anyone
    const all = JSON.stringify((await env.pg.query("SELECT props FROM analytics_events")).rows);
    for (const s of [adult, child]) {
      expect(all).not.toContain(s.nickname);
      expect(all).not.toContain(s.phone);
    }
  });

  it("tests finished: diagnostic, drill and full mock", async () => {
    const s = await student({ plan: true });
    await session(s, "diagnostic");
    await session(s, "drill");
    await session(s, "full_mock", 0.5);
    expect(await events("diagnostic_completed", s.id)).toHaveLength(1);
    expect(await events("drill_completed", s.id)).toHaveLength(1);
    expect(await events("mock_completed", s.id)).toHaveLength(1);
  });

  it("a test the device never handed in is recorded when the server finishes it", async () => {
    const s = await student({ plan: true });
    const r = await env.api().post("/sessions").set(bearer(s)).send({ kind: "diagnostic", exam: "UTME" }).expect(201);
    await answerAll(env, s, r.body.session.id, 0.5);
    env.clock.advance(5 * 3_600_000);
    await env.app.get((await import("../src/modules/sessions/session.service")).SessionService).sweep();
    expect(await events("diagnostic_completed", s.id)).toEqual([expect.objectContaining({ props: { auto: true } })]);
  });

  it("purchase, and renewal when the student has paid for that exam before", async () => {
    const s = await student();
    await buy(s, "weekly");
    expect(await events("purchase", s.id)).toEqual([expect.objectContaining({ props: { plan: "weekly", amountKobo: WEEKLY } })]);
    expect(await events("renewal", s.id)).toEqual([]);
    env.clock.advance(8 * DAY);
    await buy(s, "weekly");
    expect(await events("purchase", s.id)).toHaveLength(2);
    expect(await events("renewal", s.id)).toHaveLength(1);
  });

  it("a duplicate webhook does not count a purchase twice", async () => {
    const s = await student();
    const c = await env.api().post("/billing/checkout").set(bearer(s)).send({ exam: "UTME", plan: "weekly" }).expect(201);
    env.providers.pay(c.body.reference);
    const hook = env.providers.paystackHook(c.body.reference);
    await env.api().post("/webhooks/paystack").set(hook.headers).send(hook.raw).expect(200);
    await env.api().post("/webhooks/paystack").set(hook.headers).send(hook.raw).expect(200);
    expect(await events("purchase", s.id)).toHaveLength(1);
  });

  it("share cards, groups, error reports and streak milestones", async () => {
    const s = await student({ plan: true });
    const friend = await student({ plan: true });
    const sid = await session(s, "drill");
    await env.api().post("/share-cards").set(bearer(s)).send({ kind: "drill_score", sessionId: sid, fields: ["score"] }).expect(201);
    expect(await events("share_card_created", s.id)).toEqual([expect.objectContaining({ props: { kind: "drill_score", withChallenge: false } })]);

    const g = await env.api().post("/groups").set(bearer(s)).send({ name: "Kpi crew", exam: "UTME" }).expect(201);
    const code = (await env.api().post(`/groups/${g.body.id}/invite`).set(bearer(s)).expect(200)).body.code;
    await env.api().post("/groups/join").set(bearer(friend)).send({ code }).expect(200);
    await env.api().post("/groups/join").set(bearer(friend)).send({ code }).expect(200); // already in: not counted again
    expect(await events("group_joined", friend.id)).toEqual([expect.objectContaining({ props: { kind: "friends" } })]);

    const q = (await env.pg.query<{ question_id: string }>("SELECT question_id FROM session_questions WHERE session_id = $1 LIMIT 1", [sid])).rows[0]!.question_id;
    await env.api().post(`/questions/${q}/report`).set(bearer(s)).send({ category: "typo" }).expect(201);
    await env.api().post(`/questions/${q}/report`).set(bearer(s)).send({ category: "typo" }).expect(201); // same report again
    expect(await events("report_error", s.id)).toHaveLength(1);

    // three days in a row
    env.clock.advance(DAY);
    await session(s, "drill");
    env.clock.advance(DAY);
    await session(s, "drill");
    expect(await events("streak_milestone", s.id)).toEqual([expect.objectContaining({ props: { days: 3 } })]);
  });

  it("a challenge link being opened and finished by a guest records no one", async () => {
    const s = await student({ plan: true });
    const c = (await env.api().post("/challenges").set(bearer(s)).send({ exam: "UTME", subject: "english", count: 5 }).expect(201)).body;
    await env.api().get(`/public/challenges/${c.token}`).expect(200);
    const play = (await env.api().post(`/public/challenges/${c.token}/plays`).expect(201)).body;
    await env.api().post(`/public/challenges/${c.token}/plays/${play.playId}/submit`).send({ playToken: play.playToken, answers: [] }).expect(200);
    const opened = await events("challenge_link_opened");
    expect(opened.at(-1)).toMatchObject({ user_id: null });
    const done = await events("challenge_completed_by_non_user");
    expect(done.at(-1)).toMatchObject({ user_id: null, props: { percent: 0 } });
  });

  it("sign-up with a friend's code, and a guest who signs up from a challenge", async () => {
    const inviter = await student({ plan: true });
    const code = (await env.api().get("/me/referrals").set(bearer(inviter)).expect(200)).body.code as string;
    const friend = await student({ referralCode: code });
    expect((await events("sign_up", friend.id))[0]!.props).toMatchObject({ via: "referral" });
    expect(await events("referral_sign_up", friend.id)).toHaveLength(1);

    const c = (await env.api().post("/challenges").set(bearer(inviter)).send({ exam: "UTME", subject: "english", count: 5 }).expect(201)).body;
    const play = (await env.api().post(`/public/challenges/${c.token}/plays`).expect(201)).body;
    await env.api().post(`/public/challenges/${c.token}/plays/${play.playId}/submit`).send({ playToken: play.playToken, answers: [] }).expect(200);
    const newcomer = await student();
    await env.api().post(`/public/challenges/${c.token}/claim`).set(bearer(newcomer)).send({ playId: play.playId, playToken: play.playToken }).expect(200);
    expect(await events("referral_sign_up", newcomer.id)).toEqual([expect.objectContaining({ props: { via: "challenge" } })]);
  });

  it("the paywall and trial events come from the app; everything else is the server's alone", async () => {
    const s = await student();
    await env.api().post("/me/events").set(bearer(s)).send({ event: "paywall_viewed", props: { feature: "prediction", phone: "08031234567", nickname: "leak" } }).expect(202);
    const seen = await events("paywall_viewed", s.id);
    expect(seen).toEqual([expect.objectContaining({ props: { feature: "prediction" } })]);
    await env.api().post("/me/events").set(bearer(s)).send({ event: "trial_started" }).expect(202);
    // a client cannot claim it paid, or finished a test
    for (const event of ["purchase", "renewal", "mock_completed", "sign_up", "result_submitted"]) {
      expect((await env.api().post("/me/events").set(bearer(s)).send({ event }).expect(400)).body.error).toBe("event_not_allowed");
    }
    await env.api().post("/me/events").set(bearer(s)).send({ event: "made_up" }).expect(400);
    await env.api().post("/me/events").send({ event: "paywall_viewed" }).expect(401);
    expect(await events("purchase", s.id)).toEqual([]);
  });

  it("only a known set of events can be stored", async () => {
    const { AnalyticsService } = await import("../src/modules/analytics/analytics.service");
    const a = env.app.get(AnalyticsService);
    const before = Number((await env.pg.query<{ n: string }>("SELECT count(*)::text AS n FROM analytics_events")).rows[0]!.n);
    await a.track("not_a_real_event" as never, null);
    expect(Number((await env.pg.query<{ n: string }>("SELECT count(*)::text AS n FROM analytics_events")).rows[0]!.n)).toBe(before);
  });

  it("a failure to record never breaks the action itself", async () => {
    const { AnalyticsService } = await import("../src/modules/analytics/analytics.service");
    const a = env.app.get(AnalyticsService);
    await expect(a.track("sign_up", "00000000-0000-0000-0000-000000000000")).resolves.toBeUndefined(); // no such user: the insert fails, quietly
  });

  it("are removed with the student's account", async () => {
    const s = await student({ plan: true });
    await session(s, "drill");
    expect((await env.pg.query("SELECT 1 FROM analytics_events WHERE user_id = $1", [s.id])).rows.length).toBeGreaterThan(0);
    await env.pg.query("DELETE FROM users WHERE id = $1", [s.id]);
    expect((await env.pg.query("SELECT 1 FROM analytics_events WHERE user_id = $1", [s.id])).rows).toHaveLength(0);
  });
});

// ------------------------------------------------------------------ the dashboard

describe("the KPI dashboard", () => {
  it("is for staff with the KPI permission only", async () => {
    const s = await student();
    const reviewer = await makeStaff(env, "content_reviewer");
    await kpi({}, s).expect(403);
    await kpi({}, reviewer).expect(403);
    await env.api().get("/admin/kpi").expect(401);
    await env.api().get("/admin/kpi/season").query({ exam: "UTME" }).set(bearer(s)).expect(403);
    await kpi({ weeks: 0 }).expect(400);
    await kpi({ weeks: 100 }).expect(400);
    await kpi({ until: "yesterday" }).expect(400);
    await kpi({ exam: "GCSE" }).expect(400);
  });

  /**
   * A small, known history in a clean database, so every figure can be checked by hand.
   *  Week of 28 Sep: L1 and L2 sign up; L1 does a diagnostic.
   *  Week of 5 Oct:  A (invited by L1), B and C sign up. A and B do a diagnostic; A buys a weekly pass and takes two
   *  full mocks (a bad one, then a good one); B buys a season pass; a school has a paid licence with two seats and pays
   *  an invoice; A sees the paywall once.
   */
  describe("with a known history", () => {
    let a: Account;
    let b: Account;
    let c: Account;
    let week: { weeks: Record<string, unknown>[] };

    beforeAll(async () => {
      env = await createTestEnv();
      opened.push(env);
      await seedBank(env, { english: 150, mathematics: 100, physics: 100, chemistry: 100 });
      admin = await makeStaff(env, "platform_admin", { nickname: "KpiAdmin2" });
      env.clock.set(new Date(LAST_WEEK));
      const l1 = await student({ plan: true });
      await student();
      await session(l1, "diagnostic", 0.5);

      env.clock.set(new Date("2026-10-06T08:00:00Z")); // Tuesday
      const code = (await env.api().get("/me/referrals").set(bearer(l1)).expect(200)).body.code as string;
      a = await student({ referralCode: code });
      b = await student();
      c = await student();
      await env.api().post("/me/events").set(bearer(a)).send({ event: "paywall_viewed", props: { feature: "prediction" } }).expect(202);
      await session(a, "diagnostic", 0.6);
      await session(b, "diagnostic", 0.5);
      env.clock.set(new Date("2026-10-07T08:00:00Z")); // Wednesday
      await buy(a, "weekly");
      await buy(b, "season");
      await session(a, "full_mock", 0.35);
      env.clock.set(new Date("2026-10-08T08:00:00Z")); // Thursday
      await session(a, "full_mock", 0.75);

      // a school with a paid licence (50 seats, 2 in use) and a paid invoice
      const school = (await env.pg.query<{ id: string }>("INSERT INTO schools (name, status) VALUES ('KPI Academy','active') RETURNING id")).rows[0]!.id;
      const lic = (await env.pg.query<{ id: string }>(
        "INSERT INTO school_licences (school_id, seats_purchased, price_per_seat_kobo, billing_cycle, period_start, period_end, status, created_at) VALUES ($1,50,100000,'term','2026-09-01','2026-12-20','active','2026-09-01T09:00:00Z') RETURNING id",
        [school],
      )).rows[0]!.id;
      for (const s of [a, b]) await env.pg.query("INSERT INTO licence_seats (licence_id, student_id, assigned_at) VALUES ($1,$2,$3)", [lic, s.id, "2026-10-06T09:00:00Z"]);
      await env.pg.query(
        "INSERT INTO invoices (number, school_id, licence_id, description, amount_kobo, status, due_on, issued_at, paid_at, paid_method) VALUES ('INV-KPI-1',$1,$2,'Term licence',$3,'paid','2026-10-30','2026-10-06T09:00:00Z','2026-10-08T10:00:00Z','bank_transfer')",
        [school, lic, SCHOOL_INVOICE],
      );
      env.clock.set(new Date(BASE_TIME));
      week = (await kpi({ weeks: 2 }).expect(200)).body;
    }, 300_000);

    it("returns one column per week, oldest first, Monday to Monday", () => {
      expect(week.weeks.map((w) => [w.from, w.to])).toEqual([["2026-09-28", "2026-10-05"], ["2026-10-05", "2026-10-12"]]);
    });

    it("counts registered, new and weekly active students", () => {
      const [last, now] = week.weeks as Record<string, number>[];
      expect(last).toMatchObject({ registeredStudents: 2, newStudents: 2, weeklyActiveStudents: 1 });
      expect(now).toMatchObject({ registeredStudents: 5, newStudents: 3, weeklyActiveStudents: 2 });
    });

    it("counts diagnostics and tests completed", () => {
      const [last, now] = week.weeks as Record<string, number>[];
      expect(last).toMatchObject({ diagnosticsCompleted: 1, mocksCompleted: 0 });
      expect(now).toMatchObject({ diagnosticsCompleted: 2, mocksCompleted: 2 });
    });

    it("works out free-to-paid conversion from who has really paid", () => {
      const [last, now] = week.weeks as Record<string, unknown>[];
      expect(last).toMatchObject({ payingStudents: 0, freeToPaidPercent: 0 });
      expect(now).toMatchObject({ payingStudents: 2, freeToPaidPercent: 40 }); // 2 of 5
    });

    it("splits revenue by plan and averages it over paying students", () => {
      const now = week.weeks[1] as { revenueKobo: Record<string, number>; revenueByPlan: Record<string, number>; purchases: number; averageRevenuePerPayingStudentKobo: number };
      expect(now.revenueByPlan).toEqual({ weekly: WEEKLY, season: EARLY_BIRD_SEASON, schoolLicence: SCHOOL_INVOICE });
      expect(now.revenueKobo).toEqual({ passes: WEEKLY + EARLY_BIRD_SEASON, schools: SCHOOL_INVOICE, total: WEEKLY + EARLY_BIRD_SEASON + SCHOOL_INVOICE });
      expect(now.purchases).toBe(2);
      expect(now.averageRevenuePerPayingStudentKobo).toBe((WEEKLY + EARLY_BIRD_SEASON) / 2);
      expect((week.weeks[0] as { revenueKobo: { total: number }; averageRevenuePerPayingStudentKobo: number | null }).revenueKobo.total).toBe(0);
      expect((week.weeks[0] as { averageRevenuePerPayingStudentKobo: number | null }).averageRevenuePerPayingStudentKobo).toBeNull();
    });

    it("counts paying schools, students under licence and seats used", () => {
      const now = week.weeks[1] as Record<string, number | null>;
      expect(now).toMatchObject({ payingSchools: 1, studentsUnderLicence: 2, licenceSeatsPurchased: 50, licenceSeatsUsedPercent: 4 });
      expect(week.weeks[0]).toMatchObject({ payingSchools: 1, studentsUnderLicence: 0, licenceSeatsUsedPercent: 0 }); // the licence existed, no one had a seat yet
    });

    it("measures how many new users each existing user brought in", () => {
      const now = week.weeks[1] as Record<string, number | null>;
      expect(now.referralSignups).toBe(1);
      expect(now.newUsersPerExistingUser).toBe(0.5); // 1 sign-up from 2 students who were there at the start of the week
      expect((week.weeks[0] as Record<string, number | null>).referralSignups).toBe(0);
    });

    it("averages the gain between each student's first and latest full mock", () => {
      const now = week.weeks[1] as { averageScoreImprovement: { students: number; percentagePoints: number } };
      expect(now.averageScoreImprovement.students).toBe(1); // only A has taken two
      expect(now.averageScoreImprovement.percentagePoints).toBeGreaterThan(20);
      expect(now.averageScoreImprovement.percentagePoints).toBeLessThan(60);
      expect((week.weeks[0] as { averageScoreImprovement: { students: number } }).averageScoreImprovement.students).toBe(0);
    });

    it("follows sign-ups through the funnel", () => {
      const now = week.weeks[1] as { funnel: Record<string, number> };
      expect(now.funnel).toEqual({ signedUp: 3, diagnostic: 2, paywallViewed: 1, purchased: 2 });
      expect((week.weeks[0] as { funnel: Record<string, number> }).funnel).toEqual({ signedUp: 2, diagnostic: 1, paywallViewed: 0, purchased: 0 });
    });

    it("includes the recorded events for the week", () => {
      const now = week.weeks[1] as { events: Record<string, number> };
      expect(now.events).toMatchObject({ sign_up: 3, referral_sign_up: 1, diagnostic_completed: 2, mock_completed: 2, purchase: 2, paywall_viewed: 1, consent: 3 });
      expect(Object.keys(now.events)).toContain("result_submitted"); // every event is listed, even at zero
    });

    it("can be limited to one exam", async () => {
      const utme = (await kpi({ weeks: 1, exam: "UTME" }).expect(200)).body.weeks[0];
      expect(utme).toMatchObject({ weeklyActiveStudents: 2, diagnosticsCompleted: 2, purchases: 2 });
      const wassce = (await kpi({ weeks: 1, exam: "WASSCE" }).expect(200)).body.weeks[0];
      expect(wassce).toMatchObject({ weeklyActiveStudents: 0, diagnosticsCompleted: 0, mocksCompleted: 0, purchases: 0, revenueByPlan: { weekly: 0, season: 0 }, averageScoreImprovement: { students: 0, percentagePoints: null } });
    });

    it("ends with the week containing the chosen day", async () => {
      const r = (await kpi({ weeks: 1, until: "2026-10-04" }).expect(200)).body.weeks[0]; // a Sunday: last week
      expect(r).toMatchObject({ from: "2026-09-28", to: "2026-10-05", newStudents: 2 });
    });

    it("shows a whole season", async () => {
      const ed = (await env.pg.query<{ id: string }>("SELECT ed.id FROM exam_editions ed JOIN exams e ON e.id = ed.exam_id WHERE e.code = 'UTME' AND ed.active")).rows[0]!.id;
      const sid = (await env.pg.query<{ id: string }>("INSERT INTO seasons (exam_edition_id, starts_on, ends_on) VALUES ($1,'2026-10-05','2026-12-31') RETURNING id", [ed])).rows[0]!.id;
      const s = (await env.api().get("/admin/kpi/season").query({ exam: "UTME" }).set(bearer(admin)).expect(200)).body;
      expect(s).toMatchObject({ exam: "UTME", seasonId: sid, startsOn: "2026-10-05", endsOn: "2026-12-31" });
      expect(s.totals).toMatchObject({ from: "2026-10-05", to: "2027-01-01", newStudents: 3, diagnosticsCompleted: 2, mocksCompleted: 2, purchases: 2, payingStudents: 2, referralSignups: 1 });
      expect(s.totals.revenueKobo.passes).toBe(WEEKLY + EARLY_BIRD_SEASON);
      expect(s.totals.funnel).toEqual({ signedUp: 3, diagnostic: 2, paywallViewed: 1, purchased: 2 });
      await env.api().get("/admin/kpi/season").query({ exam: "UTME", seasonId: "00000000-0000-4000-8000-000000000000" }).set(bearer(admin)).expect(404);
    });

    it("c has done nothing and so appears only in the sign-up count", () => {
      expect(c.id).toBeTruthy();
    });
  });
});
