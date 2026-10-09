import { AnalyticsService } from "../analytics/analytics.service";
import { Inject, Injectable } from "@nestjs/common";
import { randomBytes } from "node:crypto";
import { DEFAULT_BLOCKLIST, OtpPurpose, Role, ageOn, hashPassword, isMinor, validateNickname, validatePassword, verifyPassword, ADULT_AGE } from "@a1/core";
import { DB, Db, all, one } from "../../db/db";
import { AuthUser, RATE_STORE, RateStore, TokenService, UserLoader } from "../../common/auth";
import { badRequest, conflict, fail, isUniqueViolation } from "../../common/errors";
import { AppConfig, CLOCK, CONFIG, Clock, normalisePhone } from "../../common/platform";
import { OtpService } from "./otp.service";

export interface Session {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

export interface Credentials {
  phone?: string;
  otp?: string;
  email?: string;
  password?: string;
}

export interface NewAccount extends Credentials {
  nickname: string;
  dateOfBirth?: string;
  realName?: string;
  referralCode?: string;
  device?: string;
  ip?: string;
}

const REFERRAL_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const INVALID_LOGIN = "Those details did not match. Check them and try again.";

export function newReferralCode(): string {
  const bytes = randomBytes(8);
  return Array.from(bytes, (b) => REFERRAL_ALPHABET[b % REFERRAL_ALPHABET.length]).join("");
}

@Injectable()
export class AuthService {
  constructor(
    @Inject(DB) private db: Db,
    @Inject(CONFIG) private cfg: AppConfig,
    @Inject(CLOCK) private clock: Clock,
    @Inject(OtpService) private otp: OtpService,
    @Inject(TokenService) private tokens: TokenService,
    @Inject(UserLoader) private loader: UserLoader,
    @Inject(RATE_STORE) private rates: RateStore,
    @Inject(AnalyticsService) private analytics: AnalyticsService,
  ) {}

  // ------------------------------------------------------------ helpers

  async blocklist(): Promise<string[]> {
    return (await all<{ term: string }>(this.db, "SELECT term FROM blocklist_terms WHERE kind = 'profanity'")).map((r) => r.term);
  }

  async checkNickname(nickname: string): Promise<{ available: boolean; reason?: string }> {
    const v = validateNickname(nickname, [...DEFAULT_BLOCKLIST, ...(await this.blocklist())]);
    if (!v.ok) return { available: false, reason: v.reasonIfInvalid };
    const taken = await one(this.db, "SELECT 1 FROM users WHERE lower(nickname) = lower($1) AND deleted_at IS NULL", [nickname.trim()]);
    return taken ? { available: false, reason: "That nickname is taken." } : { available: true };
  }

  private parseDob(dob: string | undefined, required: boolean): Date | null {
    if (!dob) {
      if (required) badRequest("dob_required", "Please add your date of birth.");
      return null;
    }
    const d = new Date(dob + "T00:00:00Z");
    if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== dob) return badRequest("dob_invalid", "That date of birth does not look right.");
    const age = ageOn(d, this.clock.now());
    if (age < 0 || age > 100) return badRequest("dob_invalid", "That date of birth does not look right.");
    return d;
  }

  private async currentPolicyIds(db: Db): Promise<string[]> {
    const rows = await all<{ id: string }>(
      db,
      `SELECT DISTINCT ON (kind) id FROM policy_versions WHERE kind IN ('privacy','terms') ORDER BY kind, published_at DESC`,
    );
    if (rows.length < 2) fail(500, "policy_missing", "Privacy and terms versions are not configured.");
    return rows.map((r) => r.id);
  }

  async currentPolicyVersionId(kind: "privacy" | "terms" | "results_sharing", db: Db = this.db): Promise<string> {
    const r = await one<{ id: string }>(db, "SELECT id FROM policy_versions WHERE kind = $1 ORDER BY published_at DESC LIMIT 1", [kind]);
    if (!r) fail(500, "policy_missing", `No ${kind} policy version configured.`);
    return r.id;
  }

  /** Validates credentials, proves phone possession (OTP) and returns normalised contact + password hash. */
  private async prepareCredentials(c: Credentials, nickname: string): Promise<{ phone: string | null; email: string | null; passwordHash: string | null; otpPurposeUsed: boolean }> {
    const phone = c.phone ? normalisePhone(c.phone) : null;
    if (c.phone && !phone) badRequest("phone_invalid", "Enter a Nigerian mobile number, like 0803 123 4567.");
    const email = c.email ? c.email.trim().toLowerCase() : null;
    if (!phone && !email) badRequest("contact_required", "Add a phone number or an email address.");
    if (phone && email) badRequest("one_contact", "Use either a phone number or an email address.");

    if (phone) {
      if (!c.otp) badRequest("otp_required", "Enter the code we sent to your phone.");
    } else if (!c.password) badRequest("password_required", "Choose a password.");

    let passwordHash: string | null = null;
    if (c.password) {
      const problems = validatePassword(c.password, { nickname, phone: phone ?? undefined, email: email ?? undefined });
      if (problems.length) badRequest("password_weak", problems.join(" "));
      passwordHash = await hashPassword(c.password);
    }
    return { phone, email, passwordHash, otpPurposeUsed: !!phone };
  }

  private async createUser(
    db: Db,
    u: { phone: string | null; email: string | null; passwordHash: string | null; nickname: string; realName?: string; dob: Date | null; status: AuthUser["status"] },
  ): Promise<string> {
    try {
      const row = await one<{ id: string }>(
        db,
        `INSERT INTO users (phone, email, password_hash, nickname, real_name, date_of_birth, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [u.phone, u.email, u.passwordHash, u.nickname.trim(), u.realName?.trim() || null, u.dob ? u.dob.toISOString().slice(0, 10) : null, u.status],
      );
      return row!.id;
    } catch (e) {
      if (isUniqueViolation(e, "users_phone_uq")) return conflict("phone_taken", "That phone number already has an account. Try logging in.");
      if (isUniqueViolation(e, "users_email_uq")) return conflict("email_taken", "That email already has an account. Try logging in.");
      if (isUniqueViolation(e, "users_nickname_uq")) return conflict("nickname_taken", "That nickname is taken.");
      throw e;
    }
  }

  // ------------------------------------------------------------ OTP

  /** Always answers the same way, so nobody can use this to find out who has an account. */
  async requestOtp(phoneInput: string, purpose: Extract<OtpPurpose, "signup" | "login" | "password_reset">, ip?: string): Promise<{ sent: true }> {
    const phone = normalisePhone(phoneInput);
    if (!phone) return badRequest("phone_invalid", "Enter a Nigerian mobile number, like 0803 123 4567.");
    if (purpose !== "signup") {
      const exists = await one(this.db, "SELECT 1 FROM users WHERE phone = $1 AND deleted_at IS NULL AND status <> 'suspended'", [phone]);
      if (!exists) return { sent: true };
    }
    await this.otp.send(phone, purpose, { ip });
    return { sent: true };
  }

  // ------------------------------------------------------------ registration

  /** Student sign-up (R1.1). Under-18 accounts start in `pending_consent`. */
  async registerStudent(input: NewAccount): Promise<{ session: Session; user: { id: string; nickname: string; status: string; consentRequired: boolean } }> {
    const nick = await this.checkNickname(input.nickname);
    if (!nick.available) return nick.reason === "That nickname is taken." ? conflict("nickname_taken", nick.reason) : badRequest("nickname_invalid", nick.reason);
    const dob = this.parseDob(input.dateOfBirth, true)!;
    if (ageOn(dob, this.clock.now()) < this.cfg.MIN_SIGNUP_AGE) badRequest("too_young", "A1 Squad is for students aged " + this.cfg.MIN_SIGNUP_AGE + " and above.");
    const creds = await this.prepareCredentials(input, input.nickname);
    if (creds.phone) await this.otp.verify(creds.phone, "signup", input.otp!);

    const minor = isMinor(dob, this.clock.now());
    const policyIds = await this.currentPolicyIds(this.db);
    let referredBy: string | null = null;
    const userId = await this.db.tx(async (tx) => {
      const id = await this.createUser(tx, { ...creds, nickname: input.nickname, realName: input.realName, dob, status: minor ? "pending_consent" : "active" });
      await tx.query("INSERT INTO user_roles (user_id, role, verified_at) VALUES ($1,'student',now())", [id]);

      if (input.referralCode) {
        const ref = await one<{ user_id: string }>(tx, "SELECT user_id FROM student_profiles WHERE referral_code = $1", [input.referralCode.trim().toUpperCase()]);
        referredBy = ref?.user_id ?? null; // an unknown code is ignored, never an error
      }
      for (let attempt = 0; ; attempt++) {
        try {
          await tx.query("SAVEPOINT ref");
          await tx.query("INSERT INTO student_profiles (user_id, referral_code, referred_by, joined_via) VALUES ($1,$2,$3,$4)", [id, newReferralCode(), referredBy, referredBy ? "referral" : "direct"]);
          await tx.query("RELEASE SAVEPOINT ref");
          break;
        } catch (e) {
          await tx.query("ROLLBACK TO SAVEPOINT ref");
          if (!isUniqueViolation(e) || attempt > 4) throw e;
        }
      }
      if (referredBy) await tx.query("INSERT INTO referrals (referrer_id, referred_id, via, created_at) VALUES ($1,$2,'code',$3) ON CONFLICT DO NOTHING", [referredBy, id, this.clock.now()]);
      for (const pid of policyIds) await tx.query("INSERT INTO policy_acceptances (user_id, policy_version_id) VALUES ($1,$2)", [id, pid]);

      if (!minor) {
        await tx.query(
          `INSERT INTO consents (student_id, purpose, granted_by_type, granted_by_user_id, method, policy_version_id, evidence, granted_at)
           VALUES ($1,'account_processing','self',$1,$2,$3,$4::jsonb,$5)`,
          [id, creds.phone ? "otp_sms" : "email_link", policyIds[0], JSON.stringify({ adult: true, age_at_signup: ageOn(dob, this.clock.now()), threshold: ADULT_AGE }), this.clock.now()],
        );
      }
      return id;
    });
    const session = await this.tokens.issue(userId, input.device);
    await this.analytics.track("sign_up", userId, { minor, via: referredBy ? "referral" : "direct" });
    if (!minor) await this.analytics.track("consent", userId, { purpose: "account_processing", by: "self" });
    if (referredBy) await this.analytics.track("referral_sign_up", userId, { referrerId: referredBy });
    return { session, user: { id: userId, nickname: input.nickname.trim(), status: minor ? "pending_consent" : "active", consentRequired: minor } };
  }

  /** Generic account creation for adult roles that sign up themselves (parent, teacher). */
  async registerAdult(input: NewAccount, role: "parent" | "teacher", schoolId?: string): Promise<{ session: Session; userId: string }> {
    const nickname = input.nickname || `${role === "parent" ? "Parent" : "Teacher"}${randomBytes(3).readUIntBE(0, 3) % 100000}`;
    const nick = await this.checkNickname(nickname);
    if (!nick.available) return nick.reason === "That nickname is taken." ? conflict("nickname_taken", nick.reason) : badRequest("nickname_invalid", nick.reason);
    const creds = await this.prepareCredentials(input, nickname);
    if (creds.phone) await this.otp.verify(creds.phone, "signup", input.otp!);
    if (role === "teacher") {
      const school = await one(this.db, "SELECT 1 FROM schools WHERE id = $1 AND status <> 'suspended'", [schoolId]);
      if (!school) badRequest("school_not_found", "We could not find that school.");
    }
    const policyIds = await this.currentPolicyIds(this.db);
    const userId = await this.db.tx(async (tx) => {
      const id = await this.createUser(tx, { ...creds, nickname, realName: input.realName, dob: null, status: "active" });
      // Teachers wait for verification by a school admin; parents are usable straight away.
      await tx.query(`INSERT INTO user_roles (user_id, role, school_id, verified_at) VALUES ($1,$2,$3,${role === "parent" ? "now()" : "NULL"})`, [id, role, role === "teacher" ? schoolId : null]);
      if (role === "teacher") await tx.query("INSERT INTO teacher_verifications (user_id, school_id) VALUES ($1,$2)", [id, schoolId]);
      for (const pid of policyIds) await tx.query("INSERT INTO policy_acceptances (user_id, policy_version_id) VALUES ($1,$2)", [id, pid]);
      return id;
    });
    return { session: await this.tokens.issue(userId, input.device), userId };
  }

  // ------------------------------------------------------------ login

  private async findByContact(identifier: string): Promise<{ id: string; password_hash: string | null; status: string } | undefined> {
    const phone = identifier.includes("@") ? null : normalisePhone(identifier);
    if (phone) return one(this.db, "SELECT id, password_hash, status FROM users WHERE phone = $1 AND deleted_at IS NULL", [phone]);
    if (identifier.includes("@")) return one(this.db, "SELECT id, password_hash, status FROM users WHERE lower(email) = lower($1) AND deleted_at IS NULL", [identifier.trim()]);
    return undefined;
  }

  /** Per-account throttle on top of the per-IP one, so a botnet cannot guess one account's password. */
  private throttleAccount(key: string) {
    const d = this.rates.hit(`acct:${key}`, this.clock.now().getTime(), { limit: 10, windowMs: 15 * 60_000 });
    if (!d.allowed) fail(429, "rate_limited", "Too many tries. Please wait a few minutes.", { retryAfterSeconds: Math.ceil(d.retryAfterMs / 1000) });
  }

  private static dummyHash: Promise<string> | undefined;

  async loginPassword(identifier: string, password: string, device?: string): Promise<Session> {
    const user = await this.findByContact(identifier);
    this.throttleAccount(user?.id ?? "unknown:" + identifier.toLowerCase());
    // Always run a hash comparison so response time does not reveal whether the account exists.
    AuthService.dummyHash ??= hashPassword("not-a-real-password-0");
    const ok = await verifyPassword(password, user?.password_hash ?? (await AuthService.dummyHash));
    if (!user || !user.password_hash || !ok || user.status === "suspended" || user.status === "deleted") return fail(401, "invalid_credentials", INVALID_LOGIN);
    return this.tokens.issue(user.id, device);
  }

  async loginOtp(phoneInput: string, code: string, device?: string): Promise<Session> {
    const phone = normalisePhone(phoneInput);
    if (!phone) return fail(401, "invalid_credentials", INVALID_LOGIN);
    this.throttleAccount("otp:" + phone);
    const user = await this.findByContact(phone);
    if (!user || user.status === "suspended" || user.status === "deleted") return fail(401, "invalid_credentials", INVALID_LOGIN);
    await this.otp.verify(phone, "login", code);
    return this.tokens.issue(user.id, device);
  }

  async refresh(refreshToken: string): Promise<Session> {
    const s = await this.tokens.refresh(refreshToken);
    if (!s) return fail(401, "invalid_session", "Please log in again.");
    return s;
  }

  async logout(refreshToken: string): Promise<void> {
    await this.tokens.revoke(refreshToken);
  }

  // ------------------------------------------------------------ password reset

  async requestPasswordReset(identifier: string, ip?: string): Promise<{ sent: true }> {
    const user = await this.findByContact(identifier);
    if (user && user.status !== "suspended") {
      const row = await one<{ phone: string | null; email: string | null }>(this.db, "SELECT phone, email FROM users WHERE id = $1", [user.id]);
      const target = row?.phone ?? row?.email;
      if (target) await this.otp.send(target, "password_reset", { ip });
    }
    return { sent: true };
  }

  async resetPassword(identifier: string, code: string, newPassword: string): Promise<void> {
    const user = await this.findByContact(identifier);
    if (!user) return badRequest("otp_invalid", "That code didn't work. Check it, or ask for a new one.");
    const row = await one<{ nickname: string; phone: string | null; email: string | null }>(this.db, "SELECT nickname, phone, email FROM users WHERE id = $1", [user.id]);
    const target = row!.phone ?? row!.email!;
    const problems = validatePassword(newPassword, { nickname: row!.nickname, phone: row!.phone ?? undefined, email: row!.email ?? undefined });
    if (problems.length) badRequest("password_weak", problems.join(" "));
    await this.otp.verify(target, "password_reset", code);
    await this.db.tx(async (tx) => {
      await tx.query("UPDATE users SET password_hash = $2, updated_at = now() WHERE id = $1", [user.id, await hashPassword(newPassword)]);
      await tx.query("UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL", [user.id]); // log out everywhere
    });
  }

  // ------------------------------------------------------------ me

  async me(user: AuthUser) {
    const now = this.clock.now();
    const profile = await one<Record<string, unknown>>(
      this.db,
      `SELECT class_level, school_id, school_name_free_text, daily_minutes, to_char(notify_time,'HH24:MI') AS notify_time, target_score, referral_code
       FROM student_profiles WHERE user_id = $1`,
      [user.id],
    );
    const age = user.dateOfBirth ? ageOn(user.dateOfBirth, now) : null;
    return {
      id: user.id,
      nickname: user.nickname,
      status: user.status,
      roles: user.roles.map((r) => ({ role: r.role satisfies Role, schoolId: r.schoolId, verified: r.verified })),
      isMinor: user.dateOfBirth ? isMinor(user.dateOfBirth, now) : null,
      age,
      consentRequired: user.status === "pending_consent",
      profile: profile ? camel(profile) : null,
    };
  }
}

function camel(o: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(o).map(([k, v]) => [k.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase()), v]));
}
