import { hashPassword } from "@a1/core";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PERSONAL_DATA_HOLDINGS, PrivacyService } from "../src/modules/privacy/privacy.service";
import { Account, TestEnv, answerAll, bearer, createTestEnv, e164, loginWithOtp, makeStaff, registerStudent, seedBank, uniquePhone } from "./helpers";

vi.setConfig({ testTimeout: 90_000 });
const BASE_TIME = new Date("2026-10-09T09:00:00Z");
const DAY = 86_400_000;
const exams = { exams: [{ exam: "UTME", subjects: ["english", "mathematics", "physics", "chemistry"], primary: true }] };

let env: TestEnv;
let n = 0;

beforeAll(async () => {
  env = await createTestEnv();
  await seedBank(env, { english: 60, mathematics: 60, physics: 60, chemistry: 60 });
}, 240_000);
afterAll(() => env.close());
beforeEach(() => {
  env.rates.reset();
  env.clock.set(new Date(BASE_TIME));
});

async function adult(): Promise<Account> {
  const s = await registerStudent(env, { dob: "2000-01-01", nickname: `Priv${++n}${Math.random().toString(36).slice(2, 6)}` });
  await env.api().put("/me/exams").set(bearer(s)).send(exams).expect(200);
  return s;
}
const withPassword = async (s: Account, password = "Correct-Horse-9") => {
  await env.pg.query("UPDATE users SET password_hash = $2 WHERE id = $1", [s.id, await hashPassword(password)]);
  return password;
};
async function parentOf(child: Account): Promise<Account> {
  const phone = uniquePhone();
  const nickname = `Parent${Math.random().toString(36).slice(2, 8)}`;
  const u = await env.pg.query<{ id: string }>("INSERT INTO users (phone, nickname, status) VALUES ($1,$2,'active') RETURNING id", [e164(phone), nickname]);
  await env.pg.query("INSERT INTO user_roles (user_id, role, verified_at) VALUES ($1,'parent', now())", [u.rows[0]!.id]);
  await env.pg.query("INSERT INTO parent_links (parent_id, student_id, status, method) VALUES ($1,$2,'active','invite_code')", [u.rows[0]!.id, child.id]);
  return loginWithOtp(env, phone, u.rows[0]!.id, nickname);
}
const del = (s: Account, body: Record<string, unknown> = { confirm: true }) => env.api().post("/me/data-requests/delete").set(bearer(s)).send(body);
const runDue = () => env.app.get(PrivacyService).runDue();
const statusOf = async (s: Account) => (await env.pg.query<{ status: string }>("SELECT status FROM users WHERE id = $1", [s.id])).rows[0]!.status;

describe("download my data", () => {
  it("gives everything held about the account, and no secrets", async () => {
    const s = await adult();
    await withPassword(s);
    const d = await env.api().post("/sessions").set(bearer(s)).send({ kind: "diagnostic", exam: "UTME" }).expect(201);
    await answerAll(env, s, d.body.session.id, 0.6);
    await env.api().post(`/sessions/${d.body.session.id}/submit`).set(bearer(s)).send({}).expect(200);

    const res = await env.api().get("/me/data-export").set(bearer(s)).expect(200);
    expect(res.headers["content-disposition"]).toContain("attachment");
    expect(res.headers["cache-control"]).toContain("no-store");
    expect(res.body.account).toMatchObject({ id: s.id, nickname: s.nickname });
    expect(Object.keys(res.body.data)).toEqual(expect.arrayContaining(["student profile", "tests taken", "answers given", "consent records", "exams and subjects chosen"]));
    const text = JSON.stringify(res.body);
    expect(text).not.toContain("password_hash");
    expect(text).not.toMatch(/token_hash|code_hash/);
    expect(text).not.toContain("$argon2");
  });

  it("is limited to three a day, and each one is on record", async () => {
    const s = await adult();
    for (let i = 0; i < 3; i++) await env.api().get("/me/data-export").set(bearer(s)).expect(200);
    const blocked = await env.api().get("/me/data-export").set(bearer(s)).expect(409);
    expect(blocked.body.error).toBe("export_limit");
    expect((await env.api().get("/me/data-requests").set(bearer(s)).expect(200)).body.requests).toHaveLength(3);
    env.clock.advance(DAY + 1000);
    await env.api().get("/me/data-export").set(bearer(s)).expect(200);
  });

  it("nobody else's data can be fetched, and staff cannot use the student route", async () => {
    const s = await adult();
    const other = await adult();
    expect((await env.api().get("/me/data-export").set(bearer(other)).expect(200)).body.account.id).toBe(other.id);
    await env.api().get("/me/data-export").expect(401);
    const admin = await makeStaff(env, "platform_admin");
    await env.api().get("/me/data-export").set(bearer(admin)).expect(403);
    void s;
  });
});

describe("delete my account", () => {
  it("asks for confirmation, and for the password when there is one", async () => {
    const s = await adult();
    const pw = await withPassword(s);
    await del(s, {}).expect(400);
    await del(s, { confirm: false }).expect(400);
    await del(s, { confirm: true }).expect(403);
    await del(s, { confirm: true, password: "wrong-password-1" }).expect(403);
    const ok = await del(s, { confirm: true, password: pw }).expect(201);
    expect(ok.body).toMatchObject({ kind: "delete", status: "open", requestedBy: "self" });
    expect(new Date(ok.body.executeAfter).getTime()).toBe(BASE_TIME.getTime() + 7 * DAY);
  });

  it("waits for the cooling-off period, can be cancelled, and the account works meanwhile", async () => {
    const s = await adult();
    const first = (await del(s).expect(201)).body;
    await del(s).expect(409); // already scheduled
    await env.api().get("/me/exams").set(bearer(s)).expect(200);

    env.clock.advance(3 * DAY);
    await runDue();
    expect(await statusOf(s)).toBe("active");
    const cancelled = (await env.api().delete(`/me/data-requests/${first.id}`).set(bearer(s)).expect(200)).body;
    expect(cancelled.status).toBe("cancelled");

    env.clock.advance(10 * DAY);
    await runDue();
    expect(await statusOf(s)).toBe("active");
    await env.api().get("/me/exams").set(bearer(s)).expect(200);
    // asking again later is fine
    await del(s).expect(201);
  });

  it("only the person who asked can cancel", async () => {
    const s = await adult();
    const other = await adult();
    const r = (await del(s).expect(201)).body;
    await env.api().delete(`/me/data-requests/${r.id}`).set(bearer(other)).expect(404);
  });

  it("after the period: personal content is gone, the account is anonymous, sign-in stops, the phone is free again", async () => {
    const s = await adult();
    const d = await env.api().post("/sessions").set(bearer(s)).send({ kind: "diagnostic", exam: "UTME" }).expect(201);
    await answerAll(env, s, d.body.session.id, 0.6);
    await env.api().post(`/sessions/${d.body.session.id}/submit`).set(bearer(s)).send({}).expect(200);
    await env.api().put("/me/notification-settings").set(bearer(s)).send({ pushEnabled: true }).expect(200);
    const attemptsBefore = Number((await env.pg.query<{ n: string }>("SELECT count(*)::text AS n FROM attempts WHERE student_id = $1", [s.id])).rows[0]!.n);
    expect(attemptsBefore).toBeGreaterThan(0);

    await del(s).expect(201);
    env.clock.advance(7 * DAY - 1000);
    await runDue();
    expect(await statusOf(s)).toBe("active"); // not a second early
    env.clock.advance(2000);
    await runDue();
    expect(await statusOf(s)).toBe("deleted");

    const u = (await env.pg.query<Record<string, unknown>>("SELECT * FROM users WHERE id = $1", [s.id])).rows[0]!;
    expect(u).toMatchObject({ phone: null, password_hash: null, real_name: null, date_of_birth: null, status: "deleted" });
    expect(String(u.nickname)).toMatch(/^gone-/);
    expect(String(u.email)).toMatch(/@deleted\.invalid$/);
    expect(u.deleted_at).toBeTruthy();

    for (const h of PERSONAL_DATA_HOLDINGS.filter((x) => x.erase === "delete")) {
      const left = (await env.pg.query<{ n: string }>(`SELECT count(*)::text AS n FROM ${h.table} WHERE ${h.column} = $1`, [s.id])).rows[0]!.n;
      expect(left, `${h.table}.${h.column}`).toBe("0");
    }
    // learning records stay, but they now belong to no identifiable person
    expect(Number((await env.pg.query<{ n: string }>("SELECT count(*)::text AS n FROM attempts WHERE student_id = $1", [s.id])).rows[0]!.n)).toBe(attemptsBefore);
    // consent evidence stays, closed
    const consents = (await env.pg.query<{ withdrawn_at: Date | null }>("SELECT withdrawn_at FROM consents WHERE student_id = $1", [s.id])).rows;
    expect(consents.length).toBeGreaterThan(0);
    for (const c of consents) expect(c.withdrawn_at).not.toBeNull();

    // the old session no longer works, and the phone can sign up again as a new person
    await env.api().get("/me/exams").set(bearer(s)).expect(401);
    await env.api().post("/auth/refresh").send({ refreshToken: s.refreshToken }).expect(401);
    const again = await registerStudent(env, { dob: "2000-01-01", phone: s.phone, nickname: s.nickname });
    expect(again.id).not.toBe(s.id);
  });

  it("running the sweep twice, or at the same time, deletes once", async () => {
    const s = await adult();
    await del(s).expect(201);
    env.clock.advance(8 * DAY);
    await Promise.all([runDue(), runDue()]);
    expect(await statusOf(s)).toBe("deleted");
    const rows = (await env.pg.query<{ status: string }>("SELECT status FROM data_requests WHERE user_id = $1 AND kind = 'delete'", [s.id])).rows;
    expect(rows).toEqual([{ status: "done" }]);
    expect(await runDue()).toEqual({ deleted: 0 });
  });

  it("an account with a pass keeps the payment record, pointing at the anonymous account", async () => {
    const s = await adult();
    await env.pg.query("INSERT INTO subscriptions (user_id, plan, exam_id, starts_at, expires_at, source) VALUES ($1,'season',(SELECT id FROM exams WHERE code='UTME'),now(), now() + interval '30 day','admin')", [s.id]);
    await del(s).expect(201);
    env.clock.advance(8 * DAY);
    await runDue();
    expect((await env.pg.query("SELECT 1 FROM subscriptions WHERE user_id = $1", [s.id])).rows).toHaveLength(1);
  });
});

describe("a parent, for a child", () => {
  it("downloads and deletes only for a linked child", async () => {
    const child = await adult();
    const parent = await parentOf(child);
    const stranger = await parentOf(await adult());

    const res = await env.api().get(`/parent/children/${child.id}/data-export`).set(bearer(parent)).expect(200);
    expect(res.body.account.id).toBe(child.id);
    await env.api().get(`/parent/children/${child.id}/data-export`).set(bearer(stranger)).expect(404);
    await env.api().post(`/parent/children/${child.id}/data-requests/delete`).set(bearer(stranger)).send({ confirm: true }).expect(404);

    const r = (await env.api().post(`/parent/children/${child.id}/data-requests/delete`).set(bearer(parent)).send({ confirm: true }).expect(201)).body;
    expect(r).toMatchObject({ kind: "delete", requestedBy: "parent" });
    // the child sees it is scheduled, but a decision a parent made is the parent's to cancel
    const seen = (await env.api().get("/me/data-requests").set(bearer(child)).expect(200)).body.requests;
    expect(seen.find((x: { id: string }) => x.id === r.id)).toMatchObject({ id: r.id, requestedBy: "parent" });
    await env.api().delete(`/me/data-requests/${r.id}`).set(bearer(child)).expect(404);
    await env.api().delete(`/parent/children/${child.id}/data-requests/${r.id}`).set(bearer(parent)).expect(200);
  });

  it("parent accounts can ask for their own deletion too", async () => {
    const parent = await parentOf(await adult());
    await env.api().post("/me/data-requests/delete").set(bearer(parent)).send({ confirm: true }).expect(201);
    env.clock.advance(8 * DAY);
    await runDue();
    const links = await env.pg.query("SELECT 1 FROM parent_links WHERE parent_id = $1", [parent.id]);
    expect(links.rows).toHaveLength(0);
  });
});

describe("consents on record", () => {
  it("lists what the student agreed to and when", async () => {
    const s = await adult();
    const res = (await env.api().get("/me/consents").set(bearer(s)).expect(200)).body.consents;
    expect(res.length).toBeGreaterThan(0);
    expect(res[0]).toMatchObject({ purpose: "account_processing", grantedBy: "self", active: true });
  });
});

describe("support queue", () => {
  it("shows open deletions to platform admins only", async () => {
    const s = await adult();
    await del(s).expect(201);
    const admin = await makeStaff(env, "platform_admin");
    const q = (await env.api().get("/admin/data-requests").set(bearer(admin)).expect(200)).body.requests;
    expect(q.some((r: { kind: string }) => r.kind === "delete")).toBe(true);
    await env.api().get("/admin/data-requests").set(bearer(s)).expect(403);
  });
});

describe("nothing is forgotten when the schema grows", () => {
  // Every column that points at a user is either covered by export and deletion, or listed here as not personal data about that person
  // (who edited a question, which teacher owns a class, who a coupon was redeemed by). A new table has to be added to one list or the other.
  const NOT_PERSONAL = new Set([
    "user_roles.verified_by", "student_profiles.referred_by", "consents.granted_by_user_id", "data_requests.user_id", "data_requests.requested_by",
    "teacher_verifications.decided_by", "questions.created_by", "question_versions.author_id", "question_versions.reviewer_id", "import_batches.uploaded_by",
    "ai_drafts.requested_by", "ai_drafts.decided_by", "question_reports.reporter_id", "question_reports.resolved_by", "blocklist_terms.added_by",
    "otp_challenges.subject_user_id", "refresh_tokens.user_id", "cutoffs.published_by", "plan_prices.updated_by", "plan_settings.updated_by",
    "coupons.created_by", "invoices.created_by", "coupon_redemptions.user_id", "refunds.requested_by", "voucher_batches.reseller_id", "voucher_batches.created_by",
    "vouchers.sold_by", "vouchers.redeemed_by", "commission_payouts.reseller_id", "commission_payouts.recorded_by", "classes.teacher_id",
    "class_assignments.created_by", "class_sessions.created_by", "real_results.uploaded_by", "friend_groups.owner_id", "friend_challenges.created_by",
    "group_goals.created_by", "result_submissions.decided_by",
  ]);

  it("every column referencing a user is accounted for", async () => {
    const rows = (
      await env.pg.query<{ t: string; c: string }>(
        `SELECT cl.relname AS t, att.attname AS c
         FROM pg_constraint con
         JOIN pg_class cl ON cl.oid = con.conrelid
         JOIN pg_class ref ON ref.oid = con.confrelid
         JOIN pg_attribute att ON att.attrelid = con.conrelid AND att.attnum = ANY (con.conkey)
         WHERE con.contype = 'f' AND ref.relname = 'users' AND cl.relnamespace = 'public'::regnamespace`,
      )
    ).rows.map((r) => `${r.t}.${r.c}`);
    const covered = new Set(PERSONAL_DATA_HOLDINGS.map((h) => `${h.table}.${h.column}`));
    const unaccounted = rows.filter((r) => !covered.has(r) && !NOT_PERSONAL.has(r));
    expect(unaccounted).toEqual([]);
    // and the lists are real: nothing named in them has gone away
    for (const h of covered) expect(rows, h).toContain(h);
  });
});
