import { Inject, Injectable } from "@nestjs/common";
import { LimitsOverride, Kobo, PLAN_LIMITS, PurchasablePlan, limitsProblems, mergeLimits, normaliseCouponCode, patchOverride } from "@a1/core";
import { DB, Db, all, one } from "../../db/db";
import { AuthUser } from "../../common/auth";
import { AuditService } from "../../common/audit.service";
import { CLOCK, Clock } from "../../common/platform";
import { badRequest, conflict, fail, isUniqueViolation, notFound } from "../../common/errors";
import { GatewayError } from "./gateway";
import { BillingService, PaymentRow, paymentView } from "./billing.service";
import { BillingSettingsService } from "./billing-settings.service";
import { PassService, dayString } from "./pass.service";
import { EntitlementService } from "./entitlement.service";

const SELECT_PAYMENT = `SELECT p.*, e.code AS exam_code, su.nickname AS student_nickname, pu.nickname AS payer_nickname
  FROM payments p LEFT JOIN exams e ON e.id = p.exam_id LEFT JOIN users su ON su.id = p.student_id JOIN users pu ON pu.id = p.payer_id`;

/** The CMS side of money: prices, limits, seasons, coupons, payment lookup and refunds. Every change is audited. */
@Injectable()
export class BillingAdminService {
  constructor(
    @Inject(DB) private db: Db,
    @Inject(CLOCK) private clock: Clock,
    @Inject(AuditService) private audit: AuditService,
    @Inject(BillingService) private billing: BillingService,
    @Inject(BillingSettingsService) private settings: BillingSettingsService,
    @Inject(PassService) private passes: PassService,
    @Inject(EntitlementService) private ent: EntitlementService,
  ) {}

  // ------------------------------------------------------------ plans, prices, limits

  async overview() {
    const [prices, settings, limits, seasons] = await Promise.all([this.settings.prices(), this.settings.settings(), this.ent.limits(), this.passes.listSeasons()]);
    const stored = await one<{ value: LimitsOverride }>(this.db, "SELECT value FROM plan_settings WHERE key = 'limits'");
    return {
      prices: Object.values(prices),
      settings,
      limits,
      limitOverrides: stored?.value ?? {},
      seasons: seasons.map(seasonView),
    };
  }

  async setPrice(actor: AuthUser, plan: PurchasablePlan, p: { name?: string; amountKobo: Kobo; durationDays?: number | null; active?: boolean }, ip?: string) {
    return this.db.tx(async (tx) => {
      const before = (await this.settings.prices(tx))[plan];
      const next = { name: p.name ?? before.name, amountKobo: p.amountKobo, durationDays: p.durationDays !== undefined ? p.durationDays : before.durationDays, active: p.active ?? before.active };
      if (plan === "weekly" && next.durationDays === null) return badRequest("duration_required", "A Weekly Pass needs a number of days.");
      await tx.query(
        `INSERT INTO plan_prices (plan, name, amount_kobo, duration_days, active, updated_by) VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (plan) DO UPDATE SET name = $2, amount_kobo = $3, duration_days = $4, active = $5, updated_at = now(), updated_by = $6`,
        [plan, next.name, next.amountKobo, next.durationDays, next.active, actor.id],
      );
      await this.audit.record(actor, "admin:pricing:write", { type: "plan_price", id: plan }, { before, after: next }, ip, tx);
      return { plan, ...next };
    });
  }

  async setLimits(actor: AuthUser, patch: LimitsOverride, ip?: string) {
    return this.db.tx(async (tx) => {
      const stored = await one<{ value: LimitsOverride }>(tx, "SELECT value FROM plan_settings WHERE key = 'limits'");
      const next = patchOverride(stored?.value ?? {}, patch);
      const merged = mergeLimits(PLAN_LIMITS, next);
      const problems = limitsProblems(merged);
      if (problems.length > 0) return badRequest("limits_invalid", problems[0], { problems });
      await tx.query(
        `INSERT INTO plan_settings (key, value, updated_by) VALUES ('limits', $1::jsonb, $2)
         ON CONFLICT (key) DO UPDATE SET value = $1::jsonb, updated_at = now(), updated_by = $2`,
        [JSON.stringify(next), actor.id],
      );
      await this.audit.record(actor, "admin:plans:write", { type: "plan_limits", id: "limits" }, { before: stored?.value ?? {}, after: next }, ip, tx);
      return { limits: merged, overrides: next };
    });
  }

  async setSettings(actor: AuthUser, patch: Partial<{ minChargeKobo: number; siblingDiscountPercent: number; resellerCommissionRate: number; commissionBasis: "sold" | "redeemed"; schoolPricePerStudentKobo: number }>, ip?: string) {
    const keys: Record<string, string> = {
      minChargeKobo: "min_charge_kobo",
      siblingDiscountPercent: "sibling_discount_percent",
      resellerCommissionRate: "reseller_commission_rate",
      commissionBasis: "commission_basis",
      schoolPricePerStudentKobo: "school_price_per_student_kobo",
    };
    return this.db.tx(async (tx) => {
      const before = await this.settings.settings(tx);
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined) continue;
        await tx.query(
          `INSERT INTO plan_settings (key, value, updated_by) VALUES ($1, $2::jsonb, $3)
           ON CONFLICT (key) DO UPDATE SET value = $2::jsonb, updated_at = now(), updated_by = $3`,
          [keys[k], JSON.stringify(v), actor.id],
        );
      }
      const after = await this.settings.settings(tx);
      await this.audit.record(actor, "admin:plans:write", { type: "plan_settings", id: "settings" }, { before, after }, ip, tx);
      return after;
    });
  }

  // ------------------------------------------------------------ seasons

  async createSeason(actor: AuthUser, s: { exam: string; startsOn: string; endsOn: string; earlyBirdUntil?: string | null; earlyBirdPriceKobo?: number | null }, ip?: string) {
    const exam = await this.passes.exam(s.exam);
    const edition = await one<{ id: string }>(this.db, "SELECT id FROM exam_editions WHERE exam_id = $1 AND active ORDER BY year DESC LIMIT 1", [exam.id]);
    if (!edition) return conflict("no_active_edition", "That exam has no active edition.");
    if (s.endsOn <= s.startsOn) return badRequest("season_dates_invalid", "A season must end after it starts.");
    if (s.earlyBirdUntil && s.earlyBirdUntil >= s.endsOn) return badRequest("season_dates_invalid", "The early-bird deadline must be before the season ends.");
    if (!!s.earlyBirdUntil !== (s.earlyBirdPriceKobo != null)) return badRequest("early_bird_incomplete", "Set both the early-bird price and its last day, or neither.");
    return this.db.tx(async (tx) => {
      const row = (
        await tx.query<{ id: string }>(
          "INSERT INTO seasons (exam_edition_id, starts_on, ends_on, early_bird_until, early_bird_price_kobo) VALUES ($1,$2,$3,$4,$5) RETURNING id",
          [edition.id, s.startsOn, s.endsOn, s.earlyBirdUntil ?? null, s.earlyBirdPriceKobo ?? null],
        )
      ).rows[0]!;
      await this.audit.record(actor, "admin:plans:write", { type: "season", id: row.id }, { after: s }, ip, tx);
      return { id: row.id, ...s };
    });
  }

  async updateSeason(actor: AuthUser, id: string, s: { startsOn?: string; endsOn?: string; earlyBirdUntil?: string | null; earlyBirdPriceKobo?: number | null }, ip?: string) {
    return this.db.tx(async (tx) => {
      const cur = await one<{ starts_on: Date | string; ends_on: Date | string; early_bird_until: Date | string | null; early_bird_price_kobo: string | number | null }>(tx, "SELECT * FROM seasons WHERE id = $1 FOR UPDATE", [id]);
      if (!cur) return notFound("season_not_found");
      const before = { startsOn: dayString(cur.starts_on), endsOn: dayString(cur.ends_on), earlyBirdUntil: cur.early_bird_until ? dayString(cur.early_bird_until) : null, earlyBirdPriceKobo: cur.early_bird_price_kobo === null ? null : Number(cur.early_bird_price_kobo) };
      const after = {
        startsOn: s.startsOn ?? before.startsOn,
        endsOn: s.endsOn ?? before.endsOn,
        earlyBirdUntil: s.earlyBirdUntil !== undefined ? s.earlyBirdUntil : before.earlyBirdUntil,
        earlyBirdPriceKobo: s.earlyBirdPriceKobo !== undefined ? s.earlyBirdPriceKobo : before.earlyBirdPriceKobo,
      };
      if (after.endsOn <= after.startsOn) return badRequest("season_dates_invalid", "A season must end after it starts.");
      if (after.earlyBirdUntil && after.earlyBirdUntil >= after.endsOn) return badRequest("season_dates_invalid", "The early-bird deadline must be before the season ends.");
      if (!!after.earlyBirdUntil !== (after.earlyBirdPriceKobo != null)) return badRequest("early_bird_incomplete", "Set both the early-bird price and its last day, or neither.");
      await tx.query("UPDATE seasons SET starts_on = $2, ends_on = $3, early_bird_until = $4, early_bird_price_kobo = $5 WHERE id = $1", [id, after.startsOn, after.endsOn, after.earlyBirdUntil, after.earlyBirdPriceKobo]);
      await this.audit.record(actor, "admin:plans:write", { type: "season", id }, { before, after }, ip, tx);
      return { id, ...after };
    });
  }

  // ------------------------------------------------------------ coupons

  private couponView(r: Record<string, unknown>) {
    return {
      id: r.id, code: r.code, kind: r.kind, value: Number(r.value), plans: r.plans, exam: r.exam ?? null, startsAt: r.starts_at, endsAt: r.ends_at,
      maxRedemptions: r.max_redemptions, perUserLimit: r.per_user_limit, active: r.active, note: r.note, redeemed: Number(r.redeemed ?? 0), createdAt: r.created_at,
    };
  }

  async listCoupons() {
    const rows = await all<Record<string, unknown>>(
      this.db,
      `SELECT c.*, e.code AS exam, (SELECT count(*) FROM coupon_redemptions r WHERE r.coupon_id = c.id) AS redeemed
       FROM coupons c LEFT JOIN exams e ON e.id = c.exam_id ORDER BY c.created_at DESC`,
    );
    return { coupons: rows.map((r) => this.couponView(r)) };
  }

  async createCoupon(
    actor: AuthUser,
    c: { code: string; kind: "percent" | "fixed"; value: number; plans?: PurchasablePlan[]; exam?: string; startsAt?: Date; endsAt?: Date; maxRedemptions?: number; perUserLimit?: number; note?: string },
    ip?: string,
  ) {
    const code = normaliseCouponCode(c.code);
    if (!/^[A-Z0-9_-]{3,32}$/.test(code)) return badRequest("coupon_code_invalid", "Codes use letters, numbers, - and _ (3 to 32 characters).");
    if (c.kind === "percent" && (c.value < 1 || c.value > 100)) return badRequest("coupon_value_invalid", "A percentage must be between 1 and 100.");
    if (c.startsAt && c.endsAt && c.endsAt <= c.startsAt) return badRequest("coupon_dates_invalid", "A coupon must end after it starts.");
    const exam = c.exam ? await this.passes.exam(c.exam) : null;
    try {
      return await this.db.tx(async (tx) => {
        const row = (
          await tx.query<{ id: string }>(
            `INSERT INTO coupons (code, kind, value, plans, exam_id, starts_at, ends_at, max_redemptions, per_user_limit, note, created_by)
             VALUES ($1,$2,$3,$4::text[],$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
            [code, c.kind, c.value, c.plans ?? [], exam?.id ?? null, c.startsAt ?? null, c.endsAt ?? null, c.maxRedemptions ?? null, c.perUserLimit ?? 1, c.note ?? null, actor.id],
          )
        ).rows[0]!;
        await this.audit.record(actor, "admin:pricing:write", { type: "coupon", id: row.id }, { after: { ...c, code } }, ip, tx);
        return { id: row.id, code };
      });
    } catch (e) {
      if (isUniqueViolation(e)) return conflict("coupon_exists", "A coupon with that code already exists.");
      throw e;
    }
  }

  async updateCoupon(actor: AuthUser, id: string, p: { active?: boolean; endsAt?: Date | null; maxRedemptions?: number | null; note?: string | null }, ip?: string) {
    return this.db.tx(async (tx) => {
      const before = await one<Record<string, unknown>>(tx, "SELECT active, ends_at, max_redemptions, note FROM coupons WHERE id = $1 FOR UPDATE", [id]);
      if (!before) return notFound("coupon_not_found");
      await tx.query(
        "UPDATE coupons SET active = COALESCE($2, active), ends_at = CASE WHEN $3::boolean THEN $4 ELSE ends_at END, max_redemptions = CASE WHEN $5::boolean THEN $6 ELSE max_redemptions END, note = CASE WHEN $7::boolean THEN $8 ELSE note END WHERE id = $1",
        [id, p.active ?? null, p.endsAt !== undefined, p.endsAt ?? null, p.maxRedemptions !== undefined, p.maxRedemptions ?? null, p.note !== undefined, p.note ?? null],
      );
      await this.audit.record(actor, "admin:pricing:write", { type: "coupon", id }, { before, after: p }, ip, tx);
      return { id, ...p };
    });
  }

  // ------------------------------------------------------------ payments and refunds

  async listPayments(f: { status?: string; reference?: string; payerId?: string; studentId?: string; limit?: number }) {
    const where: string[] = [];
    const params: unknown[] = [];
    const add = (sql: string, v: unknown) => {
      params.push(v);
      where.push(sql.replace("?", `$${params.length}`));
    };
    if (f.status) add("p.status = ?", f.status);
    if (f.reference) add("p.reference = ?", f.reference);
    if (f.payerId) add("p.payer_id = ?", f.payerId);
    if (f.studentId) add("p.student_id = ?", f.studentId);
    params.push(f.limit ?? 50);
    const rows = await all<PaymentRow>(this.db, `${SELECT_PAYMENT} ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY p.created_at DESC LIMIT $${params.length}`, params);
    return { payments: rows.map((r) => ({ ...paymentView(r), flagReason: r.flag_reason, providerId: r.provider_id, payer: { id: r.payer_id, nickname: r.payer_nickname } })) };
  }

  async getPayment(reference: string) {
    const p = await one<PaymentRow>(this.db, `${SELECT_PAYMENT} WHERE p.reference = $1`, [reference]);
    if (!p) return notFound("payment_not_found");
    const [events, refunds] = await Promise.all([
      all(this.db, "SELECT gateway, event_id, outcome, amount_kobo, received_at FROM payment_events WHERE reference = $1 ORDER BY received_at", [reference]),
      all(this.db, "SELECT id, amount_kobo, reason, status, provider_ref, access_ended, created_at FROM refunds WHERE payment_id = $1 ORDER BY created_at", [p.id]),
    ]);
    return { ...paymentView(p), flagReason: p.flag_reason, providerId: p.provider_id, payer: { id: p.payer_id, nickname: p.payer_nickname }, events, refunds };
  }

  /**
   * Refund a confirmed payment, in full or in part. A full refund of a pass ends the access it bought.
   * `recordOnly` is for money already returned outside the gateway (for example from the provider's dashboard).
   */
  async refund(actor: AuthUser, reference: string, r: { amountKobo?: Kobo; reason: string; recordOnly?: boolean }, ip?: string) {
    const p = await one<PaymentRow>(this.db, "SELECT * FROM payments WHERE reference = $1", [reference]);
    if (!p) return notFound("payment_not_found");
    if (p.status !== "success" && p.status !== "partially_refunded") return conflict("not_refundable", "Only a confirmed payment can be refunded.");
    const remaining = Number(p.amount_kobo) - Number(p.refunded_kobo);
    const amount = r.amountKobo ?? remaining;
    if (amount <= 0 || amount > remaining) return badRequest("refund_amount_invalid", `You can refund at most ${remaining} kobo of this payment.`);

    let providerRef: string | null = null;
    if (!r.recordOnly) {
      const gw = this.billing.gatewayByName(p.gateway);
      if (!gw) return fail(503, "payments_unavailable", "That payment gateway is not configured.");
      try {
        providerRef = (await gw.refund({ reference, providerId: p.provider_id ?? undefined, amountKobo: amount, reason: r.reason })).providerRef;
      } catch (e) {
        return fail(502, "refund_failed", e instanceof GatewayError ? e.message : "The gateway could not process the refund.");
      }
    }

    return this.db.tx(async (tx) => {
      const cur = (await one<PaymentRow>(tx, "SELECT * FROM payments WHERE id = $1 FOR UPDATE", [p.id]))!;
      const nowRefunded = Number(cur.refunded_kobo) + amount;
      if (nowRefunded > Number(cur.amount_kobo)) return conflict("already_refunded", "That payment has already been refunded.");
      const full = nowRefunded === Number(cur.amount_kobo);
      const now = this.clock.now();
      let accessEnded = false;
      if (full && cur.purpose === "pass") {
        // end access now; the CHECK needs expires_at > starts_at
        const res = await tx.query(
          "UPDATE subscriptions SET status = 'cancelled', starts_at = LEAST(starts_at, $2::timestamptz - interval '1 second'), expires_at = $2::timestamptz WHERE payment_id = $1 AND expires_at > $2::timestamptz RETURNING id",
          [cur.id, now],
        );
        accessEnded = res.rows.length > 0;
      }
      await tx.query("UPDATE payments SET refunded_kobo = $2, status = $3 WHERE id = $1", [cur.id, nowRefunded, full ? "refunded" : "partially_refunded"]);
      const row = (
        await tx.query<{ id: string }>(
          "INSERT INTO refunds (payment_id, amount_kobo, reason, status, provider_ref, access_ended, requested_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id",
          [cur.id, amount, r.reason, r.recordOnly ? "recorded_manually" : "processed", providerRef, accessEnded, actor.id],
        )
      ).rows[0]!;
      await this.audit.record(actor, "admin:refunds:process", { type: "payment", id: cur.reference }, { before: { status: cur.status, refundedKobo: Number(cur.refunded_kobo) }, after: { status: full ? "refunded" : "partially_refunded", refundedKobo: nowRefunded, amount, reason: r.reason, recordOnly: !!r.recordOnly } }, ip, tx);
      return { refundId: row.id, status: full ? "refunded" : "partially_refunded", refundedKobo: nowRefunded, accessEnded };
    });
  }

  /** Support tool: give a student a pass without a payment (goodwill, a failed payment that was refunded elsewhere, a partnership). */
  async grantPass(actor: AuthUser, g: { studentId: string; plan: PurchasablePlan; exam: string; reason: string }, ip?: string) {
    const exam = await this.passes.exam(g.exam);
    const student = await one(this.db, "SELECT 1 FROM user_roles WHERE user_id = $1 AND role = 'student'", [g.studentId]);
    if (!student) return notFound("student_not_found");
    return this.db.tx(async (tx) => {
      const season = g.plan === "season" ? await this.passes.seasonFor(exam.id, tx) : null;
      const grant = await this.passes.grant({ userId: g.studentId, plan: g.plan, examId: exam.id, season, source: "admin", sourceRef: `admin:${actor.id}` }, tx);
      await this.audit.record(actor, "admin:users:support", { type: "subscription", id: grant.subscriptionId }, { after: { ...g, expiresAt: grant.expiresAt } }, ip, tx);
      return { subscriptionId: grant.subscriptionId, expiresAt: grant.expiresAt };
    });
  }
}

const seasonView = (s: { id: string; exam: string; year: number; starts_on: Date | string; ends_on: Date | string; early_bird_until: Date | string | null; early_bird_price_kobo: string | number | null }) => ({
  id: s.id,
  exam: s.exam,
  year: s.year,
  startsOn: dayString(s.starts_on),
  endsOn: dayString(s.ends_on),
  earlyBirdUntil: s.early_bird_until ? dayString(s.early_bird_until) : null,
  earlyBirdPriceKobo: s.early_bird_price_kobo === null ? null : Number(s.early_bird_price_kobo),
});
