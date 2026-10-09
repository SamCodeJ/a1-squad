import { Inject, Injectable } from "@nestjs/common";
import { OtpPurpose, OTP_TTL_SECONDS, canSendOtp, generateOtp, hashOtp, verifyOtp } from "@a1/core";
import { DB, Db, all, one } from "../../db/db";
import { badRequest, fail } from "../../common/errors";
import { AppConfig, CLOCK, CONFIG, Clock, EMAIL, EmailProvider, SMS, SmsProvider } from "../../common/platform";

interface ChallengeRow {
  id: string;
  target: string;
  purpose: OtpPurpose;
  code_hash: string;
  expires_at: Date;
  attempts: number;
  consumed_at: Date | null;
  subject_user_id: string | null;
}

const NOT_ACCEPTED = "That code didn't work. Check it, or ask for a new one.";

@Injectable()
export class OtpService {
  constructor(
    @Inject(DB) private db: Db,
    @Inject(CONFIG) private cfg: AppConfig,
    @Inject(CLOCK) private clock: Clock,
    @Inject(SMS) private sms: SmsProvider,
    @Inject(EMAIL) private email: EmailProvider,
  ) {}

  /** Send a one-time code to a phone or email. Enforces cooldown and hourly limit per target. */
  async send(
    target: string,
    purpose: OtpPurpose,
    opts: { subjectUserId?: string; ip?: string; message?: (code: string) => string; db?: Db } = {},
  ): Promise<{ id: string }> {
    const db = opts.db ?? this.db;
    const now = this.clock.now();
    const previous = await all<{ created_at: Date }>(db, "SELECT created_at FROM otp_challenges WHERE target = $1 AND created_at > $2 ORDER BY created_at DESC", [
      target,
      new Date(now.getTime() - 3_600_000),
    ]);
    const decision = canSendOtp(previous.map((p) => p.created_at), now);
    if (!decision.allowed) fail(429, "otp_" + decision.reason, "Please wait a moment before asking for another code.", { retryAfterSeconds: decision.retryAfterSeconds });

    const code = generateOtp();
    const inserted = await one<{ id: string }>(
      db,
      `INSERT INTO otp_challenges (target, purpose, code_hash, expires_at, subject_user_id, ip, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [
        target,
        purpose,
        hashOtp(code, target, purpose, this.cfg.OTP_PEPPER),
        new Date(now.getTime() + OTP_TTL_SECONDS * 1000),
        opts.subjectUserId ?? null,
        opts.ip && /^[\d.:a-fA-F]+$/.test(opts.ip) ? opts.ip : null,
        now,
      ],
    );
    const text = opts.message ? opts.message(code) : `Your A1 Squad code is ${code}. It works for ${OTP_TTL_SECONDS / 60} minutes. Do not share it with anyone.`;
    if (target.includes("@")) await this.email.send(target, "Your A1 Squad code", text);
    else await this.sms.send(target, text);
    return { id: inserted!.id };
  }

  /**
   * Check a code. A wrong code counts an attempt (and is persisted); a right code
   * is consumed atomically, so it can never be used twice.
   * Throws 400 `otp_invalid` for every failure reason (no hints to attackers).
   */
  async verify(target: string, purpose: OtpPurpose, code: string, opts: { challengeId?: string; subjectUserId?: string; db?: Db } = {}): Promise<{ challengeId: string }> {
    const db = opts.db ?? this.db;
    const now = this.clock.now();
    const row = opts.challengeId
      ? await one<ChallengeRow>(db, "SELECT * FROM otp_challenges WHERE id = $1 AND target = $2 AND purpose = $3", [opts.challengeId, target, purpose])
      : await one<ChallengeRow>(
          db,
          `SELECT * FROM otp_challenges WHERE target = $1 AND purpose = $2 AND consumed_at IS NULL
           ${opts.subjectUserId ? "AND subject_user_id = $3" : ""} ORDER BY created_at DESC LIMIT 1`,
          opts.subjectUserId ? [target, purpose, opts.subjectUserId] : [target, purpose],
        );
    if (!row) return badRequest("otp_invalid", NOT_ACCEPTED);

    const result = verifyOtp(
      { codeHash: row.code_hash, target: row.target, purpose: row.purpose, expiresAt: row.expires_at, attempts: row.attempts, consumedAt: row.consumed_at },
      code,
      now,
      this.cfg.OTP_PEPPER,
    );
    if (!result.ok) {
      if (result.reason === "wrong_code") await db.query("UPDATE otp_challenges SET attempts = attempts + 1 WHERE id = $1", [row.id]);
      return badRequest("otp_invalid", NOT_ACCEPTED);
    }
    const consumed = await db.query("UPDATE otp_challenges SET consumed_at = $2 WHERE id = $1 AND consumed_at IS NULL RETURNING id", [row.id, now]);
    if (consumed.rows.length === 0) return badRequest("otp_invalid", NOT_ACCEPTED);
    return { challengeId: row.id };
  }
}
