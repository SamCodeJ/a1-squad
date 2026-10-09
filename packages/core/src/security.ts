import { createHmac, randomBytes, randomInt, scrypt as scryptCb, timingSafeEqual } from "node:crypto";

/**
 * Security building blocks: OTP flow, password storage, rate limits.
 * Secrets (OTP pepper, JWT keys, provider keys) are ALWAYS passed in from the
 * environment by the caller; nothing here reads or contains a secret.
 */

// ------------------------------------------------------------------- OTP

export const OTP_LENGTH = 6;
export const OTP_TTL_SECONDS = 300;
export const OTP_MAX_ATTEMPTS = 5;
export const OTP_RESEND_COOLDOWN_SECONDS = 60;
export const OTP_MAX_SENDS_PER_HOUR = 5;

export type OtpPurpose = "login" | "signup" | "parent_consent" | "parent_link" | "password_reset";

/** Cryptographically random numeric code, zero padded. Never Math.random. */
export function generateOtp(length = OTP_LENGTH): string {
  return Array.from({ length }, () => randomInt(0, 10)).join("");
}

/** Only the hash is stored. Binding target and purpose stops a code being replayed elsewhere. */
export function hashOtp(code: string, target: string, purpose: OtpPurpose, pepper: string): string {
  if (!pepper || pepper.length < 16) throw new Error("OTP pepper must be a secret of at least 16 characters");
  return createHmac("sha256", pepper).update(`${purpose}|${target}|${code}`).digest("hex");
}

export interface OtpChallenge {
  codeHash: string;
  target: string;
  purpose: OtpPurpose;
  expiresAt: Date;
  attempts: number;
  consumedAt: Date | null;
}

export type OtpVerification =
  | { ok: true; challenge: OtpChallenge }
  | { ok: false; reason: "expired" | "consumed" | "too_many_attempts" | "wrong_code"; challenge: OtpChallenge };

/** Pure: returns the updated challenge to persist (attempt counted, or consumed on success). */
export function verifyOtp(challenge: OtpChallenge, input: string, now: Date, pepper: string): OtpVerification {
  if (challenge.consumedAt) return { ok: false, reason: "consumed", challenge };
  if (now >= challenge.expiresAt) return { ok: false, reason: "expired", challenge };
  if (challenge.attempts >= OTP_MAX_ATTEMPTS) return { ok: false, reason: "too_many_attempts", challenge };

  const given = Buffer.from(hashOtp(input, challenge.target, challenge.purpose, pepper));
  const real = Buffer.from(challenge.codeHash);
  const match = given.length === real.length && timingSafeEqual(given, real);
  if (!match) return { ok: false, reason: "wrong_code", challenge: { ...challenge, attempts: challenge.attempts + 1 } };
  return { ok: true, challenge: { ...challenge, consumedAt: now } };
}

export type SendDecision = { allowed: true } | { allowed: false; reason: "cooldown" | "hourly_limit"; retryAfterSeconds: number };

/** Limits OTP/SMS cost abuse and harassment of a phone number. */
export function canSendOtp(previousSends: Date[], now: Date): SendDecision {
  const sorted = [...previousSends].sort((a, b) => b.getTime() - a.getTime());
  const last = sorted[0];
  if (last) {
    const since = (now.getTime() - last.getTime()) / 1000;
    if (since < OTP_RESEND_COOLDOWN_SECONDS) return { allowed: false, reason: "cooldown", retryAfterSeconds: Math.ceil(OTP_RESEND_COOLDOWN_SECONDS - since) };
  }
  const inHour = sorted.filter((d) => now.getTime() - d.getTime() < 3_600_000);
  if (inHour.length >= OTP_MAX_SENDS_PER_HOUR) {
    const oldest = inHour[inHour.length - 1]!;
    return { allowed: false, reason: "hourly_limit", retryAfterSeconds: Math.ceil((3_600_000 - (now.getTime() - oldest.getTime())) / 1000) };
  }
  return { allowed: true };
}

// -------------------------------------------------------------- passwords

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;

const COMMON = new Set([
  "password", "password1", "12345678", "123456789", "1234567890", "qwertyui", "qwerty123", "11111111", "iloveyou", "abc12345", "admin123",
  "letmein1", "welcome1", "nigeria1", "jamb2027", "waec2027", "a1squad1", "00000000", "87654321",
]);

export function validatePassword(password: string, ctx: { nickname?: string; phone?: string; email?: string } = {}): string[] {
  const errors: string[] = [];
  if (password.length < PASSWORD_MIN_LENGTH) errors.push(`Use at least ${PASSWORD_MIN_LENGTH} characters.`);
  if (password.length > PASSWORD_MAX_LENGTH) errors.push(`Use at most ${PASSWORD_MAX_LENGTH} characters.`);
  const lower = password.toLowerCase();
  if (COMMON.has(lower)) errors.push("That password is too common.");
  if (/^(.)\1+$/.test(password)) errors.push("Do not repeat one character.");
  if (!/[a-zA-Z]/.test(password) || !/\d/.test(password)) errors.push("Use letters and numbers.");
  const personal = [ctx.nickname, ctx.phone, ctx.email?.split("@")[0]].filter((x): x is string => !!x && x.length >= 4).map((x) => x.toLowerCase());
  if (personal.some((p) => lower.includes(p))) errors.push("Do not include your name, nickname or phone number.");
  return errors;
}

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 32, maxmem: 64 * 1024 * 1024 } as const;

function scrypt(password: string, salt: Buffer, p: { N: number; r: number; p: number; keylen: number; maxmem: number }): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    scryptCb(password.normalize("NFKC"), salt, p.keylen, { N: p.N, r: p.r, p: p.p, maxmem: p.maxmem }, (err, key) => (err ? reject(err) : resolve(key))),
  );
}

/**
 * Format: scrypt$N$r$p$saltB64$hashB64. Parameters live in the hash so they can
 * be raised later (see `passwordNeedsRehash`). Swap for argon2id in the API if
 * the native dependency is acceptable; callers only use these two functions.
 */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, SCRYPT);
  return ["scrypt", SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString("base64"), key.toString("base64")].join("$");
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [alg, N, r, p, saltB64, hashB64] = stored.split("$");
  if (alg !== "scrypt" || !N || !r || !p || !saltB64 || !hashB64) return false;
  const expected = Buffer.from(hashB64, "base64");
  const key = await scrypt(password, Buffer.from(saltB64, "base64"), { N: Number(N), r: Number(r), p: Number(p), keylen: expected.length, maxmem: SCRYPT.maxmem });
  return key.length === expected.length && timingSafeEqual(key, expected);
}

export function passwordNeedsRehash(stored: string): boolean {
  const [alg, N, r, p] = stored.split("$");
  return alg !== "scrypt" || Number(N) < SCRYPT.N || Number(r) < SCRYPT.r || Number(p) < SCRYPT.p;
}

// ----------------------------------------------------------- rate limiting

export interface RateRule {
  limit: number;
  windowMs: number;
}

/** Defaults per route class; tune with real traffic. Keys are combined with ip and/or user id. */
export const RATE_LIMITS = {
  login: { limit: 5, windowMs: 15 * 60_000 },
  otp_request: { limit: 5, windowMs: 3_600_000 },
  otp_verify: { limit: 10, windowMs: 15 * 60_000 },
  register: { limit: 10, windowMs: 3_600_000 },
  password_reset: { limit: 5, windowMs: 3_600_000 },
  api_default: { limit: 120, windowMs: 60_000 },
  answer_submit: { limit: 120, windowMs: 60_000 },
  public_challenge_play: { limit: 30, windowMs: 60_000 },
  report_content: { limit: 20, windowMs: 3_600_000 },
  report_pdf: { limit: 10, windowMs: 3_600_000 },
  webhook: { limit: 600, windowMs: 60_000 },
  checkout: { limit: 30, windowMs: 3_600_000 },
  /** Voucher codes are guessable only by brute force, so guessing is throttled hard. */
  voucher_redeem: { limit: 8, windowMs: 15 * 60_000 },
  class_code: { limit: 10, windowMs: 15 * 60_000 },
  /** A result slip is a large upload; a handful of tries an hour is plenty. */
  result_submit: { limit: 6, windowMs: 3_600_000 },
  analytics_event: { limit: 60, windowMs: 60_000 },
} as const satisfies Record<string, RateRule>;
export type RateLimitKey = keyof typeof RATE_LIMITS;

export interface RateDecision {
  allowed: boolean;
  remaining: number;
  retryAfterMs: number;
  /** Updated hit timestamps (ms) to store back (Redis ZSET in production). */
  hits: number[];
}

/** Sliding-window limiter as a pure function; the store (Redis) is the caller's job. */
export function checkRateLimit(hits: number[], nowMs: number, rule: RateRule): RateDecision {
  const live = hits.filter((t) => nowMs - t < rule.windowMs);
  if (live.length >= rule.limit) {
    const oldest = Math.min(...live);
    return { allowed: false, remaining: 0, retryAfterMs: rule.windowMs - (nowMs - oldest), hits: live };
  }
  live.push(nowMs);
  return { allowed: true, remaining: rule.limit - live.length, retryAfterMs: 0, hits: live };
}
