import { Inject, Injectable, Logger } from "@nestjs/common";
import { lagosDay } from "@a1/core";
import { CLOCK, Clock } from "../../common/platform";
import { DB, Db } from "../../db/db";

/** Every event the product records (R1.14). Anything else is refused, so the table cannot fill with junk. */
export const ANALYTICS_EVENTS = [
  "sign_up",
  "consent",
  "diagnostic_completed",
  "drill_completed",
  "mock_completed",
  "paywall_viewed",
  "trial_started",
  "purchase",
  "renewal",
  "share_card_created",
  "challenge_link_opened",
  "challenge_completed_by_non_user",
  "referral_sign_up",
  "group_joined",
  "streak_milestone",
  "report_error",
  "result_submitted",
] as const;
export type AnalyticsEvent = (typeof ANALYTICS_EVENTS)[number];

/** The only events a signed-in app may report itself; everything else is recorded by the server when it happens. */
export const CLIENT_EVENTS: readonly AnalyticsEvent[] = ["paywall_viewed", "trial_started"];

/** Property names that could carry personal data are dropped, whatever the caller passes. */
const FORBIDDEN_KEY = /phone|email|name|token|otp|password|secret|address|code/i;
const MAX_PROPS = 10;
const MAX_STRING = 64;

export type Props = Record<string, string | number | boolean | null>;

export function cleanProps(input: Record<string, unknown> | undefined): Props {
  const out: Props = {};
  for (const [k, v] of Object.entries(input ?? {})) {
    if (Object.keys(out).length >= MAX_PROPS) break;
    if (!/^[a-zA-Z][a-zA-Z0-9_]{0,31}$/.test(k) || FORBIDDEN_KEY.test(k)) continue;
    if (typeof v === "string") out[k] = v.slice(0, MAX_STRING);
    else if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
    else if (typeof v === "boolean" || v === null) out[k] = v;
  }
  return out;
}

/**
 * Records events. It is deliberately best-effort: a failure to record is logged and swallowed, because losing one
 * data point must never break a payment, a test submission or a sign-up. Never call it inside a transaction
 * (the single database connection is busy); call it after the transaction has committed.
 */
@Injectable()
export class AnalyticsService {
  private log = new Logger("analytics");

  constructor(
    @Inject(DB) private db: Db,
    @Inject(CLOCK) private clock: Clock,
  ) {}

  async track(event: AnalyticsEvent, userId: string | null, props?: Record<string, unknown>): Promise<void> {
    try {
      if (!(ANALYTICS_EVENTS as readonly string[]).includes(event)) return;
      const now = this.clock.now();
      await this.db.query("INSERT INTO analytics_events (event, user_id, props, at, lagos_day) VALUES ($1,$2,$3::jsonb,$4,$5)", [event, userId, JSON.stringify(cleanProps(props)), now, lagosDay(now)]);
    } catch (e) {
      this.log.warn(`could not record ${event}: ${(e as Error).message}`);
    }
  }
}
