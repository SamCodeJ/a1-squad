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
  api: () => ReturnType<typeof request>;
  close(): Promise<void>;
}

export const TEST_ENV = {
  APP_ENV: "local",
  JWT_ACCESS_SECRET: "test-access-secret-0123456789",
  OTP_PEPPER: "test-otp-pepper-0123456789",
  ACCESS_TOKEN_TTL_SECONDS: String(60 * 60 * 24 * 30), // tests move the clock; tokens use real time
};

export async function createTestEnv(opts: { seedData?: boolean; llm?: LlmClient } = {}): Promise<TestEnv> {
  const pg = new PGlite();
  await migrate(pg, loadMigrations(join(__dirname, "..", "migrations")));
  if (opts.seedData !== false) await seed(pg);
  const db = fromPglite(pg);
  const sms = new FakeSms();
  const email = new FakeEmail();
  const push = new FakePush();
  const clock = new TestClock();
  const rates = new RateStore();
  const mod = await Test.createTestingModule({
    imports: [AppModule.forRoot({ db, config: loadConfig(TEST_ENV), clock, sms, email, push, llm: opts.llm, rateStore: rates })],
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
export async function makeStaff(env: TestEnv, role: "platform_admin" | "content_reviewer" | "school_admin" | "reseller", o: { schoolId?: string; nickname?: string } = {}): Promise<Account> {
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
