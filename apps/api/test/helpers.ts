import "reflect-metadata";
import { PGlite } from "@electric-sql/pglite";
import { Test } from "@nestjs/testing";
import { INestApplication } from "@nestjs/common";
import { NestExpressApplication } from "@nestjs/platform-express";
import { configureApp } from "../src/bootstrap";
import request from "supertest";
import { join } from "node:path";
import { AppModule } from "../src/app.module";
import { RateStore } from "../src/common/auth";
import { LlmClient } from "../src/modules/content/ai-draft.service";
import { Clock, FakeEmail, FakePush, FakeSms, loadConfig } from "../src/common/platform";
import { Db, fromPglite } from "../src/db/db";
import { loadMigrations, migrate } from "../src/db/migrate";
import { seed } from "../src/db/seed";
import { FlutterwaveGateway, PaystackGateway } from "../src/modules/billing/gateway";
import { FLW_HASH, FLW_SECRET, FakeProviders, PAYSTACK_SECRET } from "./fake-gateways";

export class TestClock implements Clock {
  constructor(private current = new Date("2026-10-09T09:00:00Z")) {}
  now() {
    return new Date(this.current);
  }
  advance(ms: number) {
    this.current = new Date(this.current.getTime() + ms);
  }
  set(d: Date) {
    this.current = d;
  }
}

export interface TestEnv {
  app: INestApplication;
  db: Db;
  pg: PGlite;
  sms: FakeSms;
  email: FakeEmail;
  push: FakePush;
  clock: TestClock;
  rates: RateStore;
  providers: FakeProviders;
  api: () => ReturnType<typeof request>;
  close(): Promise<void>;
}

export const TEST_ENV = {
  APP_ENV: "local",
  JWT_ACCESS_SECRET: "test-access-secret-0123456789",
  OTP_PEPPER: "test-otp-pepper-0123456789",
  LEADERBOARD_CACHE_SECONDS: "0", // tests change data and read it straight back
  ACCESS_TOKEN_TTL_SECONDS: String(60 * 60 * 24 * 30), // tests move the clock; tokens use real time
};

export async function createTestEnv(opts: { seedData?: boolean; llm?: LlmClient; env?: Record<string, string> } = {}): Promise<TestEnv> {
  const pg = new PGlite();
  await migrate(pg, loadMigrations(join(__dirname, "..", "migrations")));
  if (opts.seedData !== false) await seed(pg);
  const db = fromPglite(pg);
  const sms = new FakeSms();
  const email = new FakeEmail();
  const push = new FakePush();
  const clock = new TestClock();
  const rates = new RateStore();
  const providers = new FakeProviders();
  const gateways = { paystack: new PaystackGateway(PAYSTACK_SECRET, providers.fetch), flutterwave: new FlutterwaveGateway(FLW_SECRET, FLW_HASH, providers.fetch) };
  const mod = await Test.createTestingModule({
    imports: [AppModule.forRoot({ db, config: loadConfig({ ...TEST_ENV, ...opts.env }), clock, sms, email, push, llm: opts.llm, rateStore: rates, gateways })],
  }).compile();
  const app = mod.createNestApplication<NestExpressApplication>({ bodyParser: false });
  configureApp(app, { trustProxy: true }); // trust X-Forwarded-For so tests can simulate different client IPs
  await app.init();
  return {
    app,
    db,
    pg,
    sms,
    email,
    push,
    clock,
    rates,
    providers,
    api: () => request(app.getHttpServer()),
    close: async () => {
      await app.close();
      await pg.close();
    },
  };
}

// ------------------------------------------------------------- scenario helpers

let seq = 0;
export const uniquePhone = () => `0803${String(1_000_000 + ++seq).slice(-7)}`;
export const e164 = (local: string) => "+234" + local.slice(1);

export interface Account {
  id: string;
  phone: string;
  nickname: string;
  accessToken: string;
  refreshToken: string;
}
export const bearer = (a: { accessToken: string }) => ({ Authorization: `Bearer ${a.accessToken}` });

export async function registerStudent(env: TestEnv, o: { nickname?: string; dob?: string; phone?: string; referralCode?: string } = {}): Promise<Account & { status: string; consentRequired: boolean }> {
  const phone = o.phone ?? uniquePhone();
  const nickname = o.nickname ?? `Student${++seq}x`;
  env.rates.reset();
  await env.api().post("/auth/otp/request").send({ phone, purpose: "signup" }).expect(200);
  const otp = env.sms.lastCodeTo(e164(phone));
  const res = await env
    .api()
    .post("/auth/register/student")
    .send({ phone, otp, nickname, dateOfBirth: o.dob ?? "2010-03-01", referralCode: o.referralCode, acceptTerms: true });
  if (res.status !== 201) throw new Error("register failed: " + JSON.stringify(res.body));
  return {
    id: res.body.user.id,
    phone,
    nickname,
    accessToken: res.body.session.accessToken,
    refreshToken: res.body.session.refreshToken,
    status: res.body.user.status,
    consentRequired: res.body.user.consentRequired,
  };
}

/** Give an existing user a role directly (staff accounts are created by us, not by sign-up). */
export async function makeStaff(env: TestEnv, role: "platform_admin" | "content_reviewer" | "school_admin" | "reseller" | "teacher", o: { schoolId?: string; nickname?: string } = {}): Promise<Account> {
  const phone = uniquePhone();
  const nickname = o.nickname ?? `Staff${++seq}x`;
  const u = await env.pg.query<{ id: string }>("INSERT INTO users (phone, nickname, status) VALUES ($1,$2,'active') RETURNING id", [e164(phone), nickname]);
  await env.pg.query("INSERT INTO user_roles (user_id, role, school_id, verified_at) VALUES ($1,$2,$3,now())", [u.rows[0]!.id, role, o.schoolId ?? null]);
  return loginWithOtp(env, phone, u.rows[0]!.id, nickname);
}

export async function loginWithOtp(env: TestEnv, phone: string, id = "", nickname = ""): Promise<Account> {
  env.rates.reset();
  env.clock.advance(61_000); // respect OTP resend cooldown
  await env.api().post("/auth/otp/request").send({ phone, purpose: "login" }).expect(200);
  const otp = env.sms.lastCodeTo(e164(phone));
  const res = await env.api().post("/auth/login/otp").send({ phone, otp }).expect(200);
  return { id, phone, nickname, accessToken: res.body.session.accessToken, refreshToken: res.body.session.refreshToken };
}

// ------------------------------------------------------------- question bank

/**
 * Put approved questions straight into the bank (bypassing the review UI) so session
 * tests can run full-length papers. Each subject gets three topics; difficulty cycles 1-5.
 */
export async function seedBank(env: TestEnv, plan: Record<string, number>, tag = "bank"): Promise<void> {
  const author = (await env.pg.query<{ id: string }>("INSERT INTO users (email, nickname, status) VALUES ($1,$2,'active') RETURNING id", [`${tag}-author@example.com`, `Au${tag}${++seq}`.slice(0, 20)])).rows[0]!.id;
  const reviewer = (await env.pg.query<{ id: string }>("INSERT INTO users (email, nickname, status) VALUES ($1,$2,'active') RETURNING id", [`${tag}-reviewer@example.com`, `Re${tag}${++seq}`.slice(0, 20)])).rows[0]!.id;
  const utme = (await env.pg.query<{ id: string }>("SELECT sv.id FROM syllabus_versions sv JOIN exams e ON e.id = sv.exam_id WHERE e.code = 'UTME'")).rows[0]!.id;
  const exams = (await env.pg.query<{ id: string }>("SELECT id FROM exams WHERE code IN ('UTME','WASSCE')")).rows.map((r) => r.id);
  for (const [subject, count] of Object.entries(plan)) {
    const topicIds: string[] = [];
    for (let t = 0; t < 3; t++) {
      const code = `${subject}.${tag}.t${t}`;
      const row = await env.pg.query<{ id: string }>("INSERT INTO topics (syllabus_version_id, subject, code, name, sort_order) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (syllabus_version_id, code) DO UPDATE SET name = EXCLUDED.name RETURNING id", [utme, subject, code, `${subject} topic ${t}`, t]);
      topicIds.push(row.rows[0]!.id);
    }
    for (let i = 0; i < count; i++) {
      const q = await env.pg.query<{ id: string }>("INSERT INTO questions (created_by) VALUES ($1) RETURNING id", [author]);
      const v = await env.pg.query<{ id: string }>(
        `INSERT INTO question_versions (question_id, version, subject, topic_id, difficulty, source_type, stem, options, correct_index, worked_solution, option_explanations, status, author_id, reviewer_id, reviewed_at)
         VALUES ($1,1,$2,$3,$4,'original',$5,$6::jsonb,$7,'Worked solution.',$8::jsonb,'approved',$9,$10,now()) RETURNING id`,
        [q.rows[0]!.id, subject, topicIds[i % 3], (i % 5) + 1, `${tag} ${subject} question ${i}`, JSON.stringify(["alpha", "bravo", "charlie", "delta"].map((o) => `${o} ${i}`)), i % 4, JSON.stringify([null, "x", "y", "z"]), author, reviewer],
      );
      for (const exam of exams) await env.pg.query("INSERT INTO question_exams (question_version_id, exam_id) VALUES ($1,$2)", [v.rows[0]!.id, exam]);
    }
  }
}

/** The correct tapped position for every question in a session, read from the server's own tables. */
export async function correctPositions(env: TestEnv, sessionId: string): Promise<Map<string, number>> {
  const rows = await env.pg.query<{ question_id: string; option_order: number[]; correct_index: number }>(
    "SELECT sq.question_id, sq.option_order, v.correct_index FROM session_questions sq JOIN question_versions v ON v.id = sq.question_version_id WHERE sq.session_id = $1",
    [sessionId],
  );
  return new Map(rows.rows.map((r) => [r.question_id, r.option_order.indexOf(r.correct_index)]));
}

/** Answer every question (correctly, or wrongly) in a session and return the batch that was sent. */
export async function answerAll(env: TestEnv, who: { accessToken: string }, sessionId: string, mode: "correct" | "wrong" | "none" | number = "correct", seq = 1) {
  const key = await correctPositions(env, sessionId);
  const n = key.size;
  const answers = [...key].map(([questionId, pos], i) => {
    const right = typeof mode === "number" ? i < Math.round(mode * n) : mode === "correct";
    return { questionId, selectedPosition: mode === "none" ? null : right ? pos : (pos + 1) % 4, clientSeq: seq, timeSpentMs: 30_000 };
  });
  for (let i = 0; i < answers.length; i += 150) {
    await env.api().put(`/sessions/${sessionId}/answers`).set(bearer(who)).send({ answers: answers.slice(i, i + 150) }).expect(200);
  }
  return answers;
}

/** Give a student a paid pass (default: a Season Pass for UTME, valid well beyond the test's clock moves). */
export async function grantPlan(env: TestEnv, userId: string, plan: "weekly" | "season" = "season", exam: "UTME" | "WASSCE" | null = "UTME", days = 400): Promise<void> {
  const examId = exam ? (await env.pg.query<{ id: string }>("SELECT id FROM exams WHERE code = $1", [exam])).rows[0]!.id : null;
  const now = env.clock.now();
  await env.pg.query("INSERT INTO subscriptions (user_id, plan, exam_id, starts_at, expires_at, source) VALUES ($1,$2,$3,$4,$5,'admin')", [userId, plan, examId, now, new Date(now.getTime() + days * 86_400_000)]);
}
