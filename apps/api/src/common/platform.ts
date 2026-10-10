import { z } from "zod";

export interface Clock {
  now(): Date;
}
export const CLOCK = Symbol("CLOCK");
export const systemClock: Clock = { now: () => new Date() };

/** Outbound SMS/WhatsApp. Termii in production; captured in memory in dev and tests. */
export interface SmsProvider {
  send(to: string, text: string, opts?: { channel?: "sms" | "whatsapp" }): Promise<void>;
}
export const SMS = Symbol("SMS");

export class FakeSms implements SmsProvider {
  sent: { to: string; text: string; channel: string }[] = [];
  async send(to: string, text: string, opts?: { channel?: "sms" | "whatsapp" }) {
    this.sent.push({ to, text, channel: opts?.channel ?? "sms" });
  }
  /** Convenience for tests: the 6-digit code in the latest message to a number. */
  lastCodeTo(to: string): string {
    const m = [...this.sent].reverse().find((s) => s.to === to);
    const code = m && /\b(\d{6})\b/.exec(m.text)?.[1];
    if (!code) throw new Error(`No code sent to ${to}`);
    return code;
  }
}

export interface EmailProvider {
  send(to: string, subject: string, body: string): Promise<void>;
}
export const EMAIL = Symbol("EMAIL");
export class FakeEmail implements EmailProvider {
  sent: { to: string; subject: string; body: string }[] = [];
  async send(to: string, subject: string, body: string) {
    this.sent.push({ to, subject, body });
  }
}

export interface PushProvider {
  send(token: string, title: string, body: string, data?: Record<string, string>): Promise<void>;
}
export const PUSH = Symbol("PUSH");
export class FakePush implements PushProvider {
  sent: { token: string; title: string; body: string }[] = [];
  async send(token: string, title: string, body: string) {
    this.sent.push({ token, title, body });
  }
}

export const configSchema = z.object({
  APP_ENV: z.enum(["local", "staging", "production"]).default("local"),
  PORT: z.coerce.number().default(3000),
  DATABASE_URL: z.string().optional(),
  JWT_ACCESS_SECRET: z.string().min(16),
  JWT_REFRESH_SECRET: z.string().min(16).optional(),
  OTP_PEPPER: z.string().min(16),
  PAYSTACK_SECRET_KEY: z.string().optional(),
  FLUTTERWAVE_SECRET_KEY: z.string().optional(),
  /** The "secret hash" configured in the Flutterwave dashboard; sent back in the verif-hash header. */
  FLUTTERWAVE_SECRET_HASH: z.string().optional(),
  PAYMENT_GATEWAY: z.enum(["paystack", "flutterwave"]).default("paystack"),
  /** Gateways need an email; students often have only a phone, so a placeholder address is used. */
  PAYMENT_EMAIL_DOMAIN: z.string().default("pay.a1squad.example"),
  /** Keyed-hash pepper for voucher codes. Falls back to a value derived from OTP_PEPPER. */
  VOUCHER_PEPPER: z.string().min(16).optional(),
  PUBLIC_WEB_URL: z.string().default("http://localhost:3001"),
  /** Extra browser origins allowed to call the API (comma separated), e.g. the student web app. PUBLIC_WEB_URL is always allowed. */
  CORS_ORIGINS: z.string().default("http://localhost:8081"),
  /** A requested account deletion waits this long (and can be cancelled) before it is carried out. */
  ACCOUNT_DELETION_GRACE_DAYS: z.coerce.number().int().min(0).max(30).default(7),
  MIN_SIGNUP_AGE: z.coerce.number().default(10),
  /** Most students in one friend group (R1.8: configurable, 50 by default). */
  GROUP_MAX_SIZE: z.coerce.number().int().min(2).max(500).default(50),
  /** Free premium days a referrer earns per referred friend who finishes a diagnostic, and the most rewards per Lagos month (R1.10). */
  REFERRAL_REWARD_DAYS: z.coerce.number().int().min(1).max(30).default(3),
  REFERRAL_MONTHLY_CAP: z.coerce.number().int().min(1).max(100).default(5),
  /** National leaderboards are heavy to compute, so each is kept this many seconds and shared by everyone (0 = never cached). */
  LEADERBOARD_CACHE_SECONDS: z.coerce.number().int().min(0).max(600).default(60),
  /** Free premium days for every student whose real result is verified, whatever the score (R1.12). */
  RESULT_REWARD_DAYS: z.coerce.number().int().min(1).max(60).default(7),
  /** How long a challenge link keeps working. */
  CHALLENGE_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(14),
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().default(900),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().default(60),
});
export type AppConfig = z.infer<typeof configSchema>;
export const CONFIG = Symbol("CONFIG");

export function loadConfig(env: Record<string, string | undefined> = process.env): AppConfig {
  const parsed = configSchema.safeParse(env);
  if (!parsed.success) throw new Error("Invalid configuration: " + parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  if (parsed.data.APP_ENV === "production" && /change-me|test/i.test(parsed.data.JWT_ACCESS_SECRET + parsed.data.OTP_PEPPER)) {
    throw new Error("Refusing to start in production with placeholder secrets");
  }
  return parsed.data;
}

/** Normalise Nigerian phone numbers to +234XXXXXXXXXX; returns null if not a valid mobile number. */
export function normalisePhone(input: string): string | null {
  const digits = input.replace(/[\s\-().]/g, "");
  let national: string | null = null;
  if (/^\+234\d{10}$/.test(digits)) national = digits.slice(4);
  else if (/^234\d{10}$/.test(digits)) national = digits.slice(3);
  else if (/^0\d{10}$/.test(digits)) national = digits.slice(1);
  if (!national || !/^[789][01]\d{8}$/.test(national)) return null;
  return "+234" + national;
}

/** Mask for logs/evidence: +2348031234567 -> +234803***4567 */
export function maskPhone(phone: string): string {
  return phone.length < 8 ? "***" : phone.slice(0, 7) + "***" + phone.slice(-4);
}
