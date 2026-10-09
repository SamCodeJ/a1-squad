import { describe, expect, it } from "vitest";
import {
  OTP_MAX_ATTEMPTS,
  OTP_MAX_SENDS_PER_HOUR,
  OTP_TTL_SECONDS,
  OtpChallenge,
  RATE_LIMITS,
  canSendOtp,
  checkRateLimit,
  generateOtp,
  hashOtp,
  hashPassword,
  passwordNeedsRehash,
  validatePassword,
  verifyOtp,
  verifyPassword,
} from "../src";

const PEPPER = "test-pepper-not-a-real-secret-0123456789";
const NOW = new Date("2027-01-10T10:00:00Z");

function challenge(code = "123456", over: Partial<OtpChallenge> = {}): OtpChallenge {
  return {
    codeHash: hashOtp(code, "08031234567", "signup", PEPPER),
    target: "08031234567",
    purpose: "signup",
    expiresAt: new Date(NOW.getTime() + OTP_TTL_SECONDS * 1000),
    attempts: 0,
    consumedAt: null,
    ...over,
  };
}

describe("OTP", () => {
  it("generates 6-digit numeric codes, including leading zeros, that vary", () => {
    const codes = Array.from({ length: 200 }, () => generateOtp());
    expect(codes.every((c) => /^\d{6}$/.test(c))).toBe(true);
    expect(new Set(codes).size).toBeGreaterThan(150);
    expect(codes.some((c) => c.startsWith("0"))).toBe(true);
  });

  it("stores only a keyed hash bound to target and purpose", () => {
    const h = hashOtp("123456", "0803", "signup", PEPPER);
    expect(h).not.toContain("123456");
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(hashOtp("123456", "0804", "signup", PEPPER)).not.toBe(h); // other phone
    expect(hashOtp("123456", "0803", "login", PEPPER)).not.toBe(h); // other purpose
    expect(() => hashOtp("123456", "0803", "signup", "short")).toThrow(/pepper/);
  });

  it("accepts the right code once and consumes it", () => {
    const r = verifyOtp(challenge(), "123456", NOW, PEPPER);
    expect(r.ok).toBe(true);
    expect(r.challenge.consumedAt).toEqual(NOW);
    expect(verifyOtp(r.challenge, "123456", NOW, PEPPER)).toMatchObject({ ok: false, reason: "consumed" });
  });

  it("counts wrong attempts and locks after the maximum, even for the right code", () => {
    let c = challenge();
    for (let i = 0; i < OTP_MAX_ATTEMPTS; i++) {
      const r = verifyOtp(c, "000000", NOW, PEPPER);
      expect(r).toMatchObject({ ok: false, reason: "wrong_code" });
      c = r.challenge;
    }
    expect(c.attempts).toBe(OTP_MAX_ATTEMPTS);
    expect(verifyOtp(c, "123456", NOW, PEPPER)).toMatchObject({ ok: false, reason: "too_many_attempts" });
  });

  it("expires", () => {
    const later = new Date(NOW.getTime() + (OTP_TTL_SECONDS + 1) * 1000);
    expect(verifyOtp(challenge(), "123456", later, PEPPER)).toMatchObject({ ok: false, reason: "expired" });
  });

  it("a code for one phone/purpose does not verify for another", () => {
    const other = challenge("123456", { target: "08099999999" }); // hash was made for 0803...
    expect(verifyOtp(other, "123456", NOW, PEPPER)).toMatchObject({ ok: false, reason: "wrong_code" });
  });

  describe("sending limits", () => {
    const ago = (s: number) => new Date(NOW.getTime() - s * 1000);
    it("allows the first send", () => expect(canSendOtp([], NOW)).toEqual({ allowed: true }));
    it("enforces a resend cooldown", () => {
      expect(canSendOtp([ago(20)], NOW)).toEqual({ allowed: false, reason: "cooldown", retryAfterSeconds: 40 });
      expect(canSendOtp([ago(61)], NOW)).toEqual({ allowed: true });
    });
    it("enforces an hourly cap", () => {
      const sends = Array.from({ length: OTP_MAX_SENDS_PER_HOUR }, (_, i) => ago(120 + i * 600));
      const d = canSendOtp(sends, NOW);
      expect(d).toMatchObject({ allowed: false, reason: "hourly_limit" });
      // after the oldest one ages out of the window, sending is possible again
      expect(canSendOtp(sends, new Date(NOW.getTime() + 3_000_000)).allowed).toBe(true);
    });
  });
});

describe("passwords", () => {
  it("accepts a reasonable password", () => {
    expect(validatePassword("Ibadan2027rocks")).toEqual([]);
  });
  it.each([
    ["short1", /at least 8/],
    ["password", /too common/],
    ["aaaaaaaaaa", /repeat/],
    ["abcdefghij", /letters and numbers/],
    ["1234567890123", /letters and numbers/],
  ])("rejects %s", (pw, msg) => {
    expect(validatePassword(pw).join(" ")).toMatch(msg);
  });
  it("rejects passwords containing personal details", () => {
    expect(validatePassword("tunde2027pass", { nickname: "Tunde" }).join()).toMatch(/nickname/);
    expect(validatePassword("pass08031234567", { phone: "08031234567" }).join()).toMatch(/phone/);
    expect(validatePassword("adaeze12345", { email: "adaeze@mail.com" }).join()).toMatch(/nickname/);
  });
  it("rejects absurdly long input", () => {
    expect(validatePassword("a1".repeat(100)).join()).toMatch(/at most/);
  });

  it("hashes with a random salt and verifies", async () => {
    const h1 = await hashPassword("Ibadan2027rocks");
    const h2 = await hashPassword("Ibadan2027rocks");
    expect(h1).not.toBe(h2);
    expect(h1).not.toContain("Ibadan2027rocks");
    expect(h1.startsWith("scrypt$")).toBe(true);
    expect(await verifyPassword("Ibadan2027rocks", h1)).toBe(true);
    expect(await verifyPassword("ibadan2027rocks", h1)).toBe(false);
    expect(await verifyPassword("x", "garbage")).toBe(false);
    expect(passwordNeedsRehash(h1)).toBe(false);
    expect(passwordNeedsRehash("scrypt$1024$8$1$aaaa$bbbb")).toBe(true);
  });
});

describe("rate limiting", () => {
  it("allows up to the limit inside the window, then blocks with a retry time", () => {
    const rule = { limit: 3, windowMs: 1000 };
    let hits: number[] = [];
    for (let i = 0; i < 3; i++) {
      const d = checkRateLimit(hits, 100 + i, rule);
      expect(d.allowed).toBe(true);
      hits = d.hits;
    }
    const blocked = checkRateLimit(hits, 500, rule);
    expect(blocked).toMatchObject({ allowed: false, remaining: 0 });
    expect(blocked.retryAfterMs).toBe(600);
    // blocked requests are not recorded, so waiting works
    expect(checkRateLimit(blocked.hits, 1101, rule).allowed).toBe(true);
  });

  it("login and OTP routes are strictly limited compared with general API calls", () => {
    expect(RATE_LIMITS.login.limit).toBeLessThanOrEqual(5);
    expect(RATE_LIMITS.otp_request.limit).toBeLessThanOrEqual(5);
    expect(RATE_LIMITS.login.limit).toBeLessThan(RATE_LIMITS.api_default.limit);
    for (const rule of Object.values(RATE_LIMITS)) {
      expect(rule.limit).toBeGreaterThan(0);
      expect(rule.windowMs).toBeGreaterThan(0);
    }
  });
});
