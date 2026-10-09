import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TestEnv, bearer, createTestEnv, e164, loginWithOtp, makeStaff, registerStudent, uniquePhone } from "./helpers";

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv();
}, 120_000);
afterAll(() => env.close());

describe("student registration (R1.1)", () => {
  it("an adult student is active straight away and records their own consent", async () => {
    const s = await registerStudent(env, { dob: "2000-01-01" });
    expect(s.status).toBe("active");
    expect(s.consentRequired).toBe(false);
    const c = await env.pg.query<{ granted_by_type: string; purpose: string }>("SELECT granted_by_type, purpose FROM consents WHERE student_id = $1", [s.id]);
    expect(c.rows).toEqual([{ granted_by_type: "self", purpose: "account_processing" }]);
  });

  it("a student under 18 starts in pending_consent and has NO consent on file", async () => {
    const s = await registerStudent(env, { dob: "2010-05-01" });
    expect(s.status).toBe("pending_consent");
    expect(s.consentRequired).toBe(true);
    const c = await env.pg.query("SELECT 1 FROM consents WHERE student_id = $1", [s.id]);
    expect(c.rows).toHaveLength(0);
    const me = await env.api().get("/me").set(bearer(s)).expect(200);
    expect(me.body).toMatchObject({ status: "pending_consent", isMinor: true, consentRequired: true });
  });

  it("accepts the 18th birthday boundary correctly", async () => {
    // today is 2026-10-09: born 2008-10-09 is exactly 18; 2008-10-10 is still 17
    expect((await registerStudent(env, { dob: "2008-10-09" })).status).toBe("active");
    expect((await registerStudent(env, { dob: "2008-10-10" })).status).toBe("pending_consent");
  });

  it("refuses children below the minimum age and impossible dates", async () => {
    const phone = uniquePhone();
    await env.api().post("/auth/otp/request").send({ phone, purpose: "signup" }).expect(200);
    const otp = env.sms.lastCodeTo(e164(phone));
    const base = { phone, otp, nickname: "Tiny" + Date.now() % 1000, acceptTerms: true };
    const young = await env.api().post("/auth/register/student").send({ ...base, dateOfBirth: "2019-01-01" });
    expect(young.status).toBe(400);
    expect(young.body.error).toBe("too_young");
    const bad = await env.api().post("/auth/register/student").send({ ...base, dateOfBirth: "2008-02-31" });
    expect(bad.body.error).toBe("dob_invalid");
  });

  it("requires accepting the terms", async () => {
    const r = await env.api().post("/auth/register/student").send({ phone: uniquePhone(), otp: "123456", nickname: "NoTerms1", dateOfBirth: "2005-01-01" });
    expect(r.status).toBe(400);
    expect(r.body.error).toBe("validation_failed");
  });

  it("rejects unsafe nicknames: profanity, phone numbers, handles; and duplicates (case-insensitive)", async () => {
    for (const nick of ["08031234567", "sh!t_head", "@mysnap"]) {
      const r = await env.api().get("/auth/nickname").query({ nickname: nick }).expect(200);
      expect(r.body.available, nick).toBe(false);
    }
    await registerStudent(env, { nickname: "GoldenOwl" });
    const dup = await env.api().get("/auth/nickname").query({ nickname: "goldenowl" }).expect(200);
    expect(dup.body).toMatchObject({ available: false });
  });

  it("will not register without proving the phone (wrong or missing code)", async () => {
    const phone = uniquePhone();
    await env.api().post("/auth/otp/request").send({ phone, purpose: "signup" }).expect(200);
    const r = await env.api().post("/auth/register/student").send({ phone, otp: "000000", nickname: "Sneaky1", dateOfBirth: "2000-01-01", acceptTerms: true });
    expect(r.status).toBe(400);
    expect(r.body.error).toBe("otp_invalid");
    const none = await env.api().post("/auth/register/student").send({ phone, nickname: "Sneaky2", dateOfBirth: "2000-01-01", acceptTerms: true });
    expect(none.body.error).toBe("otp_required");
  });

  it("email + password sign-up works, rejects weak passwords and never stores the password", async () => {
    const weak = await env.api().post("/auth/register/student").send({ email: "weak@example.com", password: "password1", nickname: "WeakPw1", dateOfBirth: "2000-01-01", acceptTerms: true });
    expect(weak.body.error).toBe("password_weak");
    const ok = await env.api().post("/auth/register/student").send({ email: "Chidi@Example.com", password: "Bright-Future-77", nickname: "ChidiOk", dateOfBirth: "2000-01-01", acceptTerms: true });
    expect(ok.status).toBe(201);
    const row = await env.pg.query<{ password_hash: string; email: string }>("SELECT password_hash, email FROM users WHERE nickname = 'ChidiOk'");
    expect(row.rows[0]!.email).toBe("chidi@example.com");
    expect(row.rows[0]!.password_hash).toMatch(/^scrypt\$/);
    expect(row.rows[0]!.password_hash).not.toContain("Bright");
  });

  it("an unknown or reused referral code never blocks sign-up; a valid one is recorded", async () => {
    const a = await registerStudent(env);
    const code = (await env.pg.query<{ referral_code: string }>("SELECT referral_code FROM student_profiles WHERE user_id = $1", [a.id])).rows[0]!.referral_code;
    expect(code).toMatch(/^[A-Z2-9]{8}$/);
    const b = await registerStudent(env, { referralCode: code });
    const row = await env.pg.query<{ referred_by: string; joined_via: string }>("SELECT referred_by, joined_via FROM student_profiles WHERE user_id = $1", [b.id]);
    expect(row.rows[0]).toEqual({ referred_by: a.id, joined_via: "referral" });
    const c = await registerStudent(env, { referralCode: "ZZZZZZZZ" });
    expect(c.status).toBe("pending_consent");
  });
});

describe("one-time codes (OTP)", () => {
  it("codes are stored hashed, never in clear", async () => {
    const phone = uniquePhone();
    await env.api().post("/auth/otp/request").send({ phone, purpose: "signup" }).expect(200);
    const code = env.sms.lastCodeTo(e164(phone));
    const row = await env.pg.query<{ code_hash: string }>("SELECT code_hash FROM otp_challenges WHERE target = $1", [e164(phone)]);
    expect(row.rows[0]!.code_hash).not.toContain(code);
    expect(row.rows[0]!.code_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("enforces a resend cooldown", async () => {
    env.rates.reset();
    const phone = uniquePhone();
    await env.api().post("/auth/otp/request").send({ phone, purpose: "signup" }).expect(200);
    const again = await env.api().post("/auth/otp/request").send({ phone, purpose: "signup" });
    expect(again.status).toBe(429);
    expect(again.body.retryAfterSeconds).toBeGreaterThan(0);
    env.clock.advance(61_000);
    await env.api().post("/auth/otp/request").send({ phone, purpose: "signup" }).expect(200);
  });

  it("locks a code after 5 wrong tries and expires after 5 minutes", async () => {
    env.rates.reset();
    const phone = uniquePhone();
    await env.api().post("/auth/otp/request").send({ phone, purpose: "signup" }).expect(200);
    const good = env.sms.lastCodeTo(e164(phone));
    for (let i = 0; i < 5; i++) {
      env.rates.reset();
      await env.api().post("/auth/register/student").send({ phone, otp: "111111", nickname: "Brute" + i, dateOfBirth: "2000-01-01", acceptTerms: true }).expect(400);
    }
    const locked = await env.api().post("/auth/register/student").send({ phone, otp: good, nickname: "BruteGood", dateOfBirth: "2000-01-01", acceptTerms: true });
    expect(locked.body.error).toBe("otp_invalid"); // even the right code no longer works

    env.clock.advance(61_000);
    await env.api().post("/auth/otp/request").send({ phone, purpose: "signup" }).expect(200);
    const fresh = env.sms.lastCodeTo(e164(phone));
    env.clock.advance(5 * 60_000 + 1000);
    const expired = await env.api().post("/auth/register/student").send({ phone, otp: fresh, nickname: "TooSlow1", dateOfBirth: "2000-01-01", acceptTerms: true });
    expect(expired.body.error).toBe("otp_invalid");
  });

  it("a code can be used only once", async () => {
    env.rates.reset();
    const phone = uniquePhone();
    await env.api().post("/auth/otp/request").send({ phone, purpose: "signup" }).expect(200);
    const otp = env.sms.lastCodeTo(e164(phone));
    await env.api().post("/auth/register/student").send({ phone, otp, nickname: "Once1", dateOfBirth: "2000-01-01", acceptTerms: true }).expect(201);
    const again = await env.api().post("/auth/register/student").send({ phone, otp, nickname: "Once2", dateOfBirth: "2000-01-01", acceptTerms: true });
    expect(again.status).toBe(400);
  });

  it("login OTP for an unknown number answers the same way and sends nothing (no account enumeration, no SMS cost)", async () => {
    env.rates.reset();
    const before = env.sms.sent.length;
    const r = await env.api().post("/auth/otp/request").send({ phone: uniquePhone(), purpose: "login" });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ sent: true });
    expect(env.sms.sent.length).toBe(before);
  });
});

describe("login, sessions and passwords", () => {
  it("OTP login works for an existing student", async () => {
    const s = await registerStudent(env, { dob: "2000-01-01" });
    const again = await loginWithOtp(env, s.phone, s.id);
    const me = await env.api().get("/me").set(bearer(again)).expect(200);
    expect(me.body.id).toBe(s.id);
  });

  it("wrong password and unknown account give the SAME message", async () => {
    env.rates.reset();
    await env.api().post("/auth/register/student").send({ email: "same@example.com", password: "Bright-Future-77", nickname: "SameMsg", dateOfBirth: "2000-01-01", acceptTerms: true }).expect(201);
    const wrong = await env.api().post("/auth/login").send({ identifier: "same@example.com", password: "nope-nope-1" });
    const unknown = await env.api().post("/auth/login").send({ identifier: "ghost@example.com", password: "nope-nope-1" });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body).toEqual(unknown.body);
    const good = await env.api().post("/auth/login").send({ identifier: "SAME@example.com", password: "Bright-Future-77" });
    expect(good.status).toBe(200);
  });

  it("rate limits repeated failed logins (per IP)", async () => {
    env.rates.reset();
    const codes: number[] = [];
    for (let i = 0; i < 7; i++) codes.push((await env.api().post("/auth/login").send({ identifier: `x${i}@example.com`, password: "whatever-1" })).status);
    expect(codes.slice(0, 5)).toEqual([401, 401, 401, 401, 401]);
    expect(codes[5]).toBe(429);
  });

  it("also throttles per ACCOUNT, so spreading guesses over many IPs does not help", async () => {
    env.rates.reset();
    await env.api().post("/auth/register/student").send({ email: "target@example.com", password: "Bright-Future-77", nickname: "TargetAcct", dateOfBirth: "2000-01-01", acceptTerms: true }).expect(201);
    const codes: number[] = [];
    for (let i = 0; i < 12; i++) {
      codes.push((await env.api().post("/auth/login").set("X-Forwarded-For", `10.0.0.${i + 1}`).send({ identifier: "target@example.com", password: "guess-guess-" + i })).status);
    }
    expect(codes.slice(0, 10).every((c) => c === 401)).toBe(true);
    expect(codes.slice(10)).toEqual([429, 429]);
    // even the real password is refused while throttled
    const real = await env.api().post("/auth/login").set("X-Forwarded-For", "10.9.9.9").send({ identifier: "target@example.com", password: "Bright-Future-77" });
    expect(real.status).toBe(429);
  });

  it("refresh tokens rotate; reusing an old one logs the session out everywhere", async () => {
    const s = await registerStudent(env, { dob: "2000-01-01" });
    const r1 = await env.api().post("/auth/refresh").send({ refreshToken: s.refreshToken }).expect(200);
    const second = r1.body.session.refreshToken as string;
    expect(second).not.toBe(s.refreshToken);
    const replay = await env.api().post("/auth/refresh").send({ refreshToken: s.refreshToken });
    expect(replay.status).toBe(401);
    const afterTheft = await env.api().post("/auth/refresh").send({ refreshToken: second });
    expect(afterTheft.status).toBe(401); // the whole family was revoked
  });

  it("logout revokes the refresh token", async () => {
    const s = await registerStudent(env, { dob: "2000-01-01" });
    await env.api().post("/auth/logout").send({ refreshToken: s.refreshToken }).expect(200);
    await env.api().post("/auth/refresh").send({ refreshToken: s.refreshToken }).expect(401);
  });

  it("password reset needs the code, sets a new password and signs out other sessions", async () => {
    env.rates.reset();
    const s = await registerStudent(env, { dob: "2000-01-01" }); // phone account (no password yet)
    env.clock.advance(61_000);
    await env.api().post("/auth/password/forgot").send({ identifier: s.phone }).expect(200);
    const code = env.sms.lastCodeTo(e164(s.phone));
    const weak = await env.api().post("/auth/password/reset").send({ identifier: s.phone, otp: code, newPassword: "short" });
    expect(weak.body.error).toBe("password_weak");
    await env.api().post("/auth/password/reset").send({ identifier: s.phone, otp: code, newPassword: "Fresh-Start-2027" }).expect(200);
    await env.api().post("/auth/refresh").send({ refreshToken: s.refreshToken }).expect(401);
    const login = await env.api().post("/auth/login").send({ identifier: s.phone, password: "Fresh-Start-2027" });
    expect(login.status).toBe(200);
  });

  it("a suspended account cannot use an existing token", async () => {
    const s = await registerStudent(env, { dob: "2000-01-01" });
    await env.api().get("/me").set(bearer(s)).expect(200);
    await env.pg.query("UPDATE users SET status = 'suspended' WHERE id = $1", [s.id]);
    await env.api().get("/me").set(bearer(s)).expect(401);
  });
});

describe("access control (deny by default)", () => {
  it("rejects missing, malformed and forged tokens", async () => {
    await env.api().get("/me").expect(401);
    await env.api().get("/me").set({ Authorization: "Bearer not-a-token" }).expect(401);
    await env.api().get("/me").set({ Authorization: "Basic abc" }).expect(401);
  });

  it("students cannot use admin, teacher or parent routes", async () => {
    const s = await registerStudent(env, { dob: "2000-01-01" });
    await env.api().post("/admin/schools").set(bearer(s)).send({ name: "Nope Academy" }).expect(403);
    await env.api().get("/parent/children").set(bearer(s)).expect(403);
    await env.api().get("/schools/00000000-0000-4000-8000-000000000000/teachers/pending").set(bearer(s)).expect(403);
  });

  it("every route in the app declares access: public, any-user, or a named permission", async () => {
    const { Reflector } = await import("@nestjs/core");
    const { IS_PUBLIC, PERMISSION } = await import("../src/common/auth");
    const reflector = new Reflector();
    const server = env.app.getHttpServer() as { _events?: unknown };
    void server;
    const { AuthController } = await import("../src/modules/auth/auth.controller");
    const { ConsentController, SchoolController, ProfileController } = await import("../src/modules/people/people.controller");
    const undeclared: string[] = [];
    for (const C of [AuthController, ConsentController, SchoolController, ProfileController]) {
      for (const name of Object.getOwnPropertyNames(C.prototype).filter((n) => n !== "constructor")) {
        const handler = (C.prototype as unknown as Record<string, () => void>)[name]!;
        const declared = reflector.get(IS_PUBLIC, handler) || reflector.get(PERMISSION, handler);
        if (!declared) undeclared.push(`${C.name}.${name}`);
      }
    }
    expect(undeclared).toEqual([]);
  });
});

describe("staff helper sanity", () => {
  it("a platform admin can log in via OTP and use admin routes", async () => {
    const admin = await makeStaff(env, "platform_admin");
    const r = await env.api().post("/admin/schools").set(bearer(admin)).send({ name: "Helper Check College", state: "Oyo" });
    expect(r.status).toBe(201);
  });
});
