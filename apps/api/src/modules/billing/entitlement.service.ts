import { Inject, Injectable } from "@nestjs/common";
import { DepthFeature, LimitsOverride, PLAN_LIMITS, PersonalSubscription, PlanId, PlanLimits, SchoolSeat, can, mergeLimits, paywallMessage, planToUnlock, resolvePlan } from "@a1/core";
import { DB, Db, all, one } from "../../db/db";
import { CLOCK, Clock } from "../../common/platform";
import { fail } from "../../common/errors";

/**
 * The ONE place that decides what a user may use. Every feature that is
 * limited by plan asks here; nothing else looks at subscriptions.
 */
@Injectable()
export class EntitlementService {
  constructor(@Inject(DB) private db: Db, @Inject(CLOCK) private clock: Clock) {}

  /** Limits per plan: the defaults in core with any admin overrides from the CMS laid over them. */
  async limits(db: Db = this.db): Promise<Record<PlanId, PlanLimits>> {
    const row = await one<{ value: LimitsOverride }>(db, "SELECT value FROM plan_settings WHERE key = 'limits'");
    return row ? mergeLimits(PLAN_LIMITS, row.value) : PLAN_LIMITS;
  }

  private async subscriptions(userId: string, db: Db): Promise<PersonalSubscription[]> {
    const rows = await all<{ plan: "weekly" | "season"; status: PersonalSubscription["status"]; expires_at: Date; exam_id: string | null }>(
      db,
      "SELECT plan, status, expires_at, exam_id FROM subscriptions WHERE user_id = $1 AND status <> 'expired' AND expires_at > $2",
      [userId, this.clock.now()],
    );
    return rows.map((r) => ({ plan: r.plan, status: r.status, expiresAt: r.expires_at, examId: r.exam_id }));
  }

  private async seat(userId: string, db: Db): Promise<SchoolSeat | null> {
    const r = await one<{ period_end: Date; status: string; consent_id: string | null }>(
      db,
      `SELECT l.period_end, l.status, s.consent_id FROM licence_seats s JOIN school_licences l ON l.id = s.licence_id
       WHERE s.student_id = $1 AND s.released_at IS NULL ORDER BY l.period_end DESC LIMIT 1`,
      [userId],
    );
    if (!r) return null;
    // a licence runs to the end of its last day
    const expires = new Date(new Date(r.period_end).getTime() + 86_400_000);
    return { licenceActive: r.status === "active", licenceExpiresAt: expires, seatAssigned: true, consented: r.consent_id !== null };
  }

  /** The plan this user has right now. Pass `examId` for exam-specific passes; omit it to take the best across exams. */
  async planFor(userId: string, examId?: string, db: Db = this.db): Promise<PlanId> {
    const [subscriptions, schoolSeat] = await Promise.all([this.subscriptions(userId, db), this.seat(userId, db)]);
    return resolvePlan({ subscriptions, schoolSeat }, this.clock.now(), examId);
  }

  async can(userId: string, feature: DepthFeature, examId?: string, db: Db = this.db): Promise<boolean> {
    const [plan, limits] = await Promise.all([this.planFor(userId, examId, db), this.limits(db)]);
    return can(plan, feature, limits);
  }

  /** The standard "this needs a paid plan" answer. It offers the upgrade; it never shames. */
  async require(userId: string, feature: DepthFeature, examId?: string, db: Db = this.db): Promise<PlanId> {
    const [plan, limits] = await Promise.all([this.planFor(userId, examId, db), this.limits(db)]);
    if (!can(plan, feature, limits)) return fail(402, "upgrade_required", paywallMessage(), { feature, plan, neededPlan: planToUnlock(feature, limits) });
    return plan;
  }

  /** Shape the apps use to show a locked section instead of its content. */
  locked(feature: DepthFeature) {
    return { locked: true as const, feature, neededPlan: planToUnlock(feature), message: paywallMessage() };
  }

  /** Create a pass. Payment, voucher and referral flows call this; so does the admin "grant" tool. */
  async grant(
    p: { userId: string; plan: "weekly" | "season"; examId?: string | null; startsAt?: Date; expiresAt: Date; source: "payment" | "voucher" | "referral" | "admin" | "sponsor"; sourceRef?: string },
    db: Db = this.db,
  ): Promise<string> {
    const r = await db.query<{ id: string }>(
      "INSERT INTO subscriptions (user_id, plan, exam_id, starts_at, expires_at, source, source_ref) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id",
      [p.userId, p.plan, p.examId ?? null, p.startsAt ?? this.clock.now(), p.expiresAt, p.source, p.sourceRef ?? null],
    );
    return r.rows[0]!.id;
  }
}
