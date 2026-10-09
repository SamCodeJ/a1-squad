import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Account, TestEnv, answerAll, bearer, createTestEnv, e164, grantPlan, registerStudent, seedBank } from "./helpers";
import { NotificationService } from "../src/modules/notifications/notification.service";

vi.setConfig({ testTimeout: 90_000 });
/** Friday 10:00 in Lagos. */
const BASE_TIME = new Date("2026-10-09T09:00:00Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const examsBody = { exams: [{ exam: "UTME", subjects: ["english", "mathematics", "physics", "chemistry"], primary: true }] };

let env: TestEnv;
let n = 0;

beforeAll(async () => {
  env = await createTestEnv();
  await seedBank(env, { english: 120, mathematics: 40, physics: 40, chemistry: 40 });
}, 240_000);
afterAll(() => env.close());
beforeEach(() => {
  env.rates.reset();
  env.clock.set(new Date(BASE_TIME));
});

// ------------------------------------------------------------------ helpers

async function student(o: { dob?: string } = {}): Promise<Account & { status: string }> {
  const s = await registerStudent(env, { dob: o.dob ?? "2000-01-01", nickname: `Notif${++n}${Math.random().toString(36).slice(2, 6)}` });
  await env.api().put("/me/exams").set(bearer(s)).send(examsBody).expect(200);
  if (s.status === "active") await grantPlan(env, s.id);
  return s;
}
async function drill(s: Account, count = 5) {
  const r = await env.api().post("/sessions").set(bearer(s)).send({ kind: "drill", exam: "UTME", subjects: ["english"], count }).expect(201);
  await answerAll(env, s, r.body.session.id, "correct");
  await env.api().post(`/sessions/${r.body.session.id}/submit`).set(bearer(s)).send({}).expect(200);
}
const service = () => env.app.get(NotificationService);
const run = () => service().runDue({ all: true });
const setTime = (iso: string) => env.clock.set(new Date(iso));
const mine = async (s: Account) => (await env.api().get("/me/notifications").set(bearer(s)).expect(200)).body as { unread: number; items: { id: string; kind: string; title: string; body: string; read: boolean }[] };
const kinds = async (s: Account) => (await mine(s)).items.map((i) => i.kind);
const rows = async (id: string) => (await env.pg.query<{ kind: string; status: string; skip_reason: string | null; channels: string[] }>("SELECT kind, status, skip_reason, channels FROM notifications WHERE user_id = $1 ORDER BY created_at, kind", [id])).rows;
const device = (tag: string) => `device-token-${tag}-${"x".repeat(24)}`;
const xpSince = async (id: string, since: Date) => Number((await env.pg.query<{ n: string }>("SELECT coalesce(sum(delta),0)::text AS n FROM xp_ledger WHERE student_id = $1 AND created_at >= $2", [id, since])).rows[0]!.n);

// ------------------------------------------------------------------ settings and devices

describe("notification settings and devices", () => {
  it("start with everything on, and the student can change them", async () => {
    const s = await student();
    const first = (await env.api().get("/me/notification-settings").set(bearer(s)).expect(200)).body;
    expect(first).toMatchObject({ pushEnabled: true, remindersEnabled: true, promoEnabled: true, extraChannel: null, reminderTime: null, quietHours: { from: "22:00", to: "06:00" }, devices: 0 });

    const changed = (await env.api().put("/me/notification-settings").set(bearer(s)).send({ reminderTime: "17:30", extraChannel: "whatsapp", promoEnabled: false }).expect(200)).body;
    expect(changed).toMatchObject({ reminderTime: "17:30", extraChannel: "whatsapp", promoEnabled: false, pushEnabled: true });
    // a later change to one setting leaves the others alone
    expect((await env.api().put("/me/notification-settings").set(bearer(s)).send({ pushEnabled: false }).expect(200)).body).toMatchObject({ pushEnabled: false, reminderTime: "17:30", extraChannel: "whatsapp" });
    expect((await env.api().put("/me/notification-settings").set(bearer(s)).send({ extraChannel: null, reminderTime: null }).expect(200)).body).toMatchObject({ extraChannel: null, reminderTime: null });
    await env.api().put("/me/notification-settings").set(bearer(s)).send({ reminderTime: "25:99" }).expect(400);
    await env.api().put("/me/notification-settings").set(bearer(s)).send({ extraChannel: "telegram" }).expect(400);
    await env.api().get("/me/notification-settings").expect(401);
  });

  it("need a phone number before SMS or WhatsApp can be switched on", async () => {
    const s = await student();
    await env.pg.query("UPDATE users SET phone = NULL, email = 'x@example.com' WHERE id = $1", [s.id]);
    const r = await env.api().put("/me/notification-settings").set(bearer(s)).send({ extraChannel: "sms" }).expect(400);
    expect(r.body.error).toBe("phone_required");
  });

  it("register and remove a device, and a device belongs to whoever registered it last", async () => {
    const a = await student();
    const b = await student();
    const token = device("shared");
    await env.api().post("/me/devices").set(bearer(a)).send({ token, platform: "android" }).expect(200);
    await env.api().post("/me/devices").set(bearer(a)).send({ token, platform: "android" }).expect(200); // again: no duplicate
    expect((await env.api().get("/me/notification-settings").set(bearer(a))).body.devices).toBe(1);
    await env.api().post("/me/devices").set(bearer(a)).send({ token: "short", platform: "android" }).expect(400);
    await env.api().post("/me/devices").set(bearer(a)).send({ token, platform: "symbian" }).expect(400);

    // the phone is handed to someone else, who signs in on it
    await env.api().post("/me/devices").set(bearer(b)).send({ token, platform: "android" }).expect(200);
    expect((await env.api().get("/me/notification-settings").set(bearer(a))).body.devices).toBe(0);
    expect((await env.api().get("/me/notification-settings").set(bearer(b))).body.devices).toBe(1);

    // a student cannot remove someone else's device
    await env.api().delete(`/me/devices/${token}`).set(bearer(a)).expect(200);
    expect((await env.api().get("/me/notification-settings").set(bearer(b))).body.devices).toBe(1);
    await env.api().delete(`/me/devices/${token}`).set(bearer(b)).expect(200);
    expect((await env.api().get("/me/notification-settings").set(bearer(b))).body.devices).toBe(0);
  });
});

// ------------------------------------------------------------------ the daily reminder

describe("daily reminder at the chosen time", () => {
  it("goes out once, at the student's time, to their device and inbox", async () => {
    const s = await student();
    const token = device("daily");
    await env.api().post("/me/devices").set(bearer(s)).send({ token, platform: "android" }).expect(200);
    await env.api().put("/me/notification-settings").set(bearer(s)).send({ reminderTime: "17:30" }).expect(200);

    setTime("2026-10-09T16:20:00Z"); // 17:20 in Lagos: not yet
    await run();
    expect(await kinds(s)).toEqual([]);

    setTime("2026-10-09T16:35:00Z"); // 17:35
    await run();
    const inbox = await mine(s);
    expect(inbox.items.map((i) => i.kind)).toEqual(["daily_reminder"]);
    expect(inbox.unread).toBe(1);
    expect(env.push.sent.filter((p) => p.token === token)).toHaveLength(1);
    expect((await rows(s.id))[0]!.channels).toEqual(["in_app", "push"]);

    // the scheduler runs again and again; the student is told once a day
    setTime("2026-10-09T17:05:00Z");
    await run();
    await run();
    expect(await kinds(s)).toHaveLength(1);
    expect(env.push.sent.filter((p) => p.token === token)).toHaveLength(1);

    // and again tomorrow
    setTime("2026-10-10T16:35:00Z");
    await run();
    expect(await kinds(s)).toHaveLength(2);
  });

  it("is not sent to someone who has already practised today, or who switched reminders off", async () => {
    const practised = await student();
    const off = await student();
    const quiet = await student();
    for (const s of [practised, off, quiet]) await env.api().put("/me/notification-settings").set(bearer(s)).send({ reminderTime: "17:00" }).expect(200);
    await env.api().put("/me/notification-settings").set(bearer(off)).send({ remindersEnabled: false }).expect(200);
    await drill(practised); // 10:00 today

    setTime("2026-10-09T16:10:00Z");
    await run();
    expect(await kinds(practised)).toEqual([]);
    expect(await kinds(off)).toEqual([]);
    expect(await kinds(quiet)).toEqual(["daily_reminder"]);
  });

  it("is never sent in quiet hours, even if that is the time the student picked", async () => {
    const s = await student();
    await env.api().put("/me/notification-settings").set(bearer(s)).send({ reminderTime: "23:00" }).expect(200);
    for (const t of ["2026-10-09T22:30:00Z", "2026-10-10T00:30:00Z", "2026-10-10T04:30:00Z"]) {
      setTime(t); // 23:30, 01:30 and 05:30 in Lagos
      await run();
    }
    expect(await kinds(s)).toEqual([]);
  });

  it("is not sent to a child whose parent has not yet confirmed the account", async () => {
    const child = await student({ dob: "2013-06-01" });
    expect(child.status).toBe("pending_consent");
    await env.pg.query("UPDATE student_profiles SET notify_time = '17:00' WHERE user_id = $1", [child.id]);
    setTime("2026-10-09T16:10:00Z");
    await run();
    expect(await rows(child.id)).toEqual([]);

    // even a message already queued is skipped
    await service().enqueue(child.id, { kind: "assignment_due", title: "t", body: "b", dedupeKey: "manual:1" });
    await run();
    expect(await rows(child.id)).toEqual([expect.objectContaining({ status: "skipped", skip_reason: "account_inactive" })]);
  });
});

// ------------------------------------------------------------------ quiet hours

describe("quiet hours", () => {
  it("hold a message until 06:00, then send it", async () => {
    const s = await student();
    const token = device("quiet");
    await env.api().post("/me/devices").set(bearer(s)).send({ token, platform: "android" }).expect(200);
    setTime("2026-10-09T21:30:00Z"); // 22:30 in Lagos
    await service().enqueue(s.id, { kind: "assignment_due", title: "Due soon", body: "Your work is due.", dedupeKey: "late:1" });
    await run();
    expect(await kinds(s)).toEqual([]);
    expect(env.push.sent.filter((p) => p.token === token)).toHaveLength(0);
    expect((await rows(s.id))[0]).toMatchObject({ status: "queued" });

    setTime("2026-10-10T04:59:00Z"); // 05:59: still quiet
    await run();
    expect(await kinds(s)).toEqual([]);

    setTime("2026-10-10T05:05:00Z"); // 06:05
    await run();
    expect(await kinds(s)).toEqual(["assignment_due"]);
    expect(env.push.sent.filter((p) => p.token === token)).toHaveLength(1);
  });

  it("drop a message that has waited too long to be useful", async () => {
    const s = await student();
    setTime("2026-10-09T21:30:00Z");
    await service().enqueue(s.id, { kind: "assignment_due", title: "Due soon", body: "Your work is due.", dedupeKey: "stale:1" });
    setTime("2026-10-10T20:00:00Z"); // the next evening
    await run();
    expect(await rows(s.id)).toEqual([expect.objectContaining({ status: "skipped", skip_reason: "stale" })]);
  });
});

// ------------------------------------------------------------------ streak at risk

describe("streak-at-risk reminder", () => {
  it("warns in the evening when a streak will end tonight, and only then", async () => {
    const atRisk = await student();
    const safe = await student();
    await drill(atRisk); // Friday
    await drill(safe);
    env.clock.advance(DAY); // Saturday
    await drill(atRisk);
    await drill(safe);
    env.clock.advance(DAY); // Sunday
    await drill(safe); // practised today

    setTime("2026-10-11T12:00:00Z"); // 13:00: too early in the day
    await run();
    expect(await kinds(atRisk)).toEqual([]);

    setTime("2026-10-11T18:30:00Z"); // 19:30
    await run();
    const inbox = (await mine(atRisk)).items;
    expect(inbox.map((i) => i.kind)).toEqual(["streak_at_risk"]);
    expect(inbox[0]!.title).toBe("Your 2-day streak ends tonight");
    expect(await kinds(safe)).toEqual([]);

    await run(); // once per evening
    expect(await kinds(atRisk)).toHaveLength(1);
  });

  it("is not sent to someone who turned reminders off", async () => {
    const s = await student();
    await drill(s);
    await env.api().put("/me/notification-settings").set(bearer(s)).send({ remindersEnabled: false }).expect(200);
    setTime("2026-10-10T18:30:00Z");
    await run();
    expect(await kinds(s)).toEqual([]);
  });
});

// ------------------------------------------------------------------ comeback, countdown and the promo limit

describe("comeback message and double XP", () => {
  it("is sent after 3 quiet days, once, and the return earns double XP", async () => {
    const away = await student();
    const control = await student();
    await drill(away); // Friday

    setTime("2026-10-11T09:00:00Z"); // two days away: too soon
    await run();
    expect(await kinds(away)).toEqual([]);

    setTime("2026-10-12T12:00:00Z"); // Monday, 3 days and 2 hours
    await run();
    await run();
    const inbox = (await mine(away)).items;
    expect(inbox.map((i) => i.kind)).toEqual(["comeback"]);
    expect(inbox[0]!.body).toMatch(/double XP/);
    expect((await env.pg.query("SELECT 1 FROM xp_boosts WHERE student_id = $1 AND multiplier = 2", [away.id])).rows).toHaveLength(1);

    // the same effort earns twice as much for the returning student
    const since = env.clock.now();
    await drill(away, 10);
    await drill(control, 10);
    const boosted = await xpSince(away.id, since);
    const normal = await xpSince(control.id, since);
    expect(normal).toBeGreaterThan(0);
    expect(boosted).toBe(normal * 2);
  });

  it("stops asking after a month", async () => {
    const gone = await student();
    await drill(gone);
    setTime("2026-11-20T12:00:00Z"); // six weeks later
    await run();
    expect(await kinds(gone)).toEqual([]);
  });

  it("never sends more than one marketing-style message in a day", async () => {
    const away = await student();
    const active = await student();
    await drill(away); // Friday 9 Oct
    // the UTME exam is exactly 7 days after the day the comeback message goes out
    const ed = await env.pg.query<{ id: string }>("SELECT ed.id FROM exam_editions ed JOIN exams e ON e.id = ed.exam_id WHERE e.code = 'UTME' AND ed.active");
    await env.pg.query("INSERT INTO exam_dates (exam_edition_id, exam_date) VALUES ($1,'2026-10-19') ON CONFLICT (exam_edition_id) DO UPDATE SET exam_date = EXCLUDED.exam_date", [ed.rows[0]!.id]);
    setTime("2026-10-12T10:30:00Z"); // Monday 11:30 in Lagos, just over 3 days after the drill
    await drill(active); // practising today, so no comeback for them

    await run();
    expect(await kinds(away)).toEqual(["comeback"]);
    expect(await kinds(active)).toEqual(["exam_countdown"]);
    const skipped = (await rows(away.id)).find((r) => r.kind === "exam_countdown");
    expect(skipped).toMatchObject({ status: "skipped", skip_reason: "daily_promo_limit" });
    expect((await mine(active)).items[0]!.title).toBe("7 days to UTME");
  });

  it("can be switched off, and the student's reminders are unaffected", async () => {
    const s = await student();
    await drill(s);
    await env.api().put("/me/notification-settings").set(bearer(s)).send({ promoEnabled: false, reminderTime: "16:00" }).expect(200);
    setTime("2026-10-12T12:00:00Z");
    await run();
    expect(await kinds(s)).toEqual([]);
    expect((await rows(s.id)).find((r) => r.kind === "comeback")).toMatchObject({ status: "skipped", skip_reason: "promo_off" });
  });
});

// ------------------------------------------------------------------ the extra channel

describe("optional SMS and WhatsApp", () => {
  it("carry the student's own reminders, never a promotion", async () => {
    const s = await student();
    await env.api().put("/me/notification-settings").set(bearer(s)).send({ reminderTime: "17:00", extraChannel: "whatsapp", pushEnabled: false }).expect(200);
    setTime("2026-10-09T16:10:00Z");
    await run();
    const sent = env.sms.sent.filter((m) => m.to === e164(s.phone));
    expect(sent.filter((m) => /practice/i.test(m.text))).toHaveLength(1);
    expect(sent.at(-1)).toMatchObject({ channel: "whatsapp" });
    expect((await rows(s.id))[0]!.channels).toEqual(["in_app", "whatsapp"]);

    // a comeback promotion reaches the inbox only
    await drill(s);
    const before = env.sms.sent.length;
    setTime("2026-10-14T12:00:00Z");
    await run();
    expect(await kinds(s)).toContain("comeback");
    expect(env.sms.sent.length).toBe(before);
  });
});

// ------------------------------------------------------------------ due work and results

describe("work due and challenge results", () => {
  it("reminds members of an unfinished challenge, then tells each finisher where they placed", async () => {
    const owner = await student();
    const friend = await student();
    const lazy = await student();
    const inv = await env.api().post("/groups").set(bearer(owner)).send({ name: "Notify crew", exam: "UTME" }).expect(201);
    const code = (await env.api().post(`/groups/${inv.body.id}/invite`).set(bearer(owner)).expect(200)).body.code;
    await env.api().post("/groups/join").set(bearer(friend)).send({ code }).expect(200);
    await env.api().post("/groups/join").set(bearer(lazy)).send({ code }).expect(200);
    const due = new Date(BASE_TIME.getTime() + 20 * HOUR).toISOString(); // tomorrow 06:00 in Lagos
    const c = await env.api().post(`/groups/friends/${inv.body.id}/challenges`).set(bearer(owner)).send({ title: "Sprint", subject: "english", count: 5, dueAt: due }).expect(201);

    await run();
    for (const s of [owner, friend, lazy]) expect(await kinds(s)).toEqual(["assignment_due"]);
    expect((await mine(owner)).items[0]!.body).toBe('"Sprint" is due tomorrow.');

    // two of them take it
    const a = await env.api().post(`/me/challenges/${c.body.id}/start`).set(bearer(owner)).expect(200);
    const b = await env.api().post(`/me/challenges/${c.body.id}/start`).set(bearer(friend)).expect(200);
    await answerAll(env, owner, a.body.session.id, "correct");
    await env.api().post(`/sessions/${a.body.session.id}/submit`).set(bearer(owner)).send({}).expect(200);
    await answerAll(env, friend, b.body.session.id, 0.6);
    await env.api().post(`/sessions/${b.body.session.id}/submit`).set(bearer(friend)).send({}).expect(200);

    // the deadline passes
    setTime("2026-10-10T10:00:00Z");
    await run();
    await run();
    const ownerNote = (await mine(owner)).items.find((i) => i.kind === "challenge_result")!;
    const friendNote = (await mine(friend)).items.find((i) => i.kind === "challenge_result")!;
    expect(ownerNote.title).toBe("You won the challenge");
    expect(ownerNote.body).toBe('You finished 1st of 2 in "Sprint" with 5 correct.');
    expect(friendNote.body).toMatch(/^You finished 2nd of 2 in "Sprint" with \d correct\.$/);
    // someone who did not take part is not sent a result, and nobody else's name appears
    expect(await kinds(lazy)).toEqual(["assignment_due"]);
    expect(JSON.stringify([ownerNote, friendNote])).not.toMatch(/Notify crew|Notif\d/);
    // nobody is told again about work they had finished
    expect((await kinds(owner)).filter((k) => k === "assignment_due")).toHaveLength(1);
  });
});

// ------------------------------------------------------------------ the inbox

describe("the inbox", () => {
  it("lists what was sent, marks it read, and is private", async () => {
    const a = await student();
    const b = await student();
    await env.api().put("/me/notification-settings").set(bearer(a)).send({ reminderTime: "17:00" }).expect(200);
    setTime("2026-10-09T16:10:00Z");
    await run();
    const inbox = await mine(a);
    expect(inbox.unread).toBe(1);
    const id = inbox.items[0]!.id;

    await env.api().post(`/me/notifications/${id}/read`).set(bearer(b)).expect(404); // not theirs
    await env.api().post(`/me/notifications/${id}/read`).set(bearer(a)).expect(200);
    const after = await mine(a);
    expect(after.unread).toBe(0);
    expect(after.items[0]!.read).toBe(true);
    expect((await mine(b)).items).toEqual([]);
    await env.api().post(`/me/notifications/${id}/read`).expect(401);
  });

  it("does not show messages that were skipped or are still waiting", async () => {
    const s = await student();
    setTime("2026-10-09T21:30:00Z");
    await service().enqueue(s.id, { kind: "assignment_due", title: "Waiting", body: "later", dedupeKey: "wait:1" });
    await run();
    expect((await mine(s)).items).toEqual([]);
  });
});
