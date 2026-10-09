import { AnalyticsService } from "../analytics/analytics.service";
import { Inject, Injectable } from "@nestjs/common";
import { randomBytes } from "node:crypto";
import {
  COUPON_MESSAGES,
  CouponRecord,
  GatewayName,
  Kobo,
  PaymentRecord,
  PurchasablePlan,
  Quote,
  WebhookEvent,
  couponProblem,
  documentNumber,
  formatNaira,
  lagosDay,
  lagosDayStart,
  normaliseCouponCode,
  quote as computeQuote,
  settle,
} from "@a1/core";
import { DB, Db, all, one } from "../../db/db";
import { AuthUser, userCan } from "../../common/auth";
import { CLOCK, CONFIG, AppConfig, Clock, EMAIL, EmailProvider } from "../../common/platform";
import { badRequest, conflict, fail, forbidden, notFound } from "../../common/errors";
import { GATEWAYS, GatewayError, GatewayMap, PaymentGateway } from "./gateway";
import { BillingSettingsService } from "./billing-settings.service";
import { PassService, SeasonRow, dayString } from "./pass.service";
import { EntitlementService } from "./entitlement.service";
import { ngn, renderDocumentPdf } from "./document-pdf";

export interface PaymentRow {
  id: string;
  reference: string;
  purpose: "pass" | "school_invoice";
  payer_id: string;
  student_id: string | null;
  plan: PurchasablePlan | null;
  exam_id: string | null;
  season_id: string | null;
  invoice_id: string | null;
  gateway: GatewayName;
  status: PaymentRecord["status"];
  amount_kobo: string | number;
  list_kobo: string | number;
  early_bird: boolean;
  discount_source: "coupon" | "sibling" | null;
  discount_kobo: string | number;
  coupon_id: string | null;
  credit_kobo: string | number;
  credit_payment_ids: string[];
  refunded_kobo: string | number;
  processed_event_ids: string[];
  provider_id: string | null;
  checkout_url: string | null;
  flag_reason: string | null;
  receipt_no: string | null;
  paid_at: Date | null;
  created_at: Date;
  exam_code?: string | null;
  student_nickname?: string | null;
  payer_nickname?: string | null;
}

const SELECT_PAYMENT = `SELECT p.*, e.code AS exam_code, su.nickname AS student_nickname, pu.nickname AS payer_nickname
  FROM payments p LEFT JOIN exams e ON e.id = p.exam_id LEFT JOIN users su ON su.id = p.student_id JOIN users pu ON pu.id = p.payer_id`;

export interface QuoteRequest {
  plan: PurchasablePlan;
  exam: string;
  /** Pay for someone else (a parent paying for a linked child). Omit to pay for yourself. */
  studentId?: string;
  coupon?: string;
}

interface QuoteContext {
  plan: PurchasablePlan;
  exam: { id: string; code: string; name: string };
  student: { id: string; nickname: string };
  season: SeasonRow | null;
  quote: Quote;
  coupon: CouponRecord & { id: string } | null;
  siblingApplied: boolean;
  creditPaymentIds: string[];
  access: { startsAt: Date; expiresAt: Date };
}

export const paymentView = (p: PaymentRow, includeCheckout = false) => ({
  reference: p.reference,
  purpose: p.purpose,
  status: p.status,
  gateway: p.gateway,
  plan: p.plan,
  exam: p.exam_code ?? null,
  student: p.student_id ? { id: p.student_id, nickname: p.student_nickname ?? null } : null,
  amountKobo: Number(p.amount_kobo),
  listKobo: Number(p.list_kobo),
  earlyBird: p.early_bird,
  discount: { source: p.discount_source, kobo: Number(p.discount_kobo) },
  upgradeCreditKobo: Number(p.credit_kobo),
  refundedKobo: Number(p.refunded_kobo),
  receiptNo: p.receipt_no,
  paidAt: p.paid_at,
  createdAt: p.created_at,
  ...(includeCheckout && p.status === "pending" ? { checkoutUrl: p.checkout_url } : {}),
});

@Injectable()
export class BillingService {
  constructor(
    @Inject(DB) private db: Db,
    @Inject(CLOCK) private clock: Clock,
    @Inject(CONFIG) private config: AppConfig,
    @Inject(EMAIL) private email: EmailProvider,
    @Inject(GATEWAYS) private gateways: GatewayMap,
    @Inject(BillingSettingsService) private settings: BillingSettingsService,
    @Inject(PassService) private passes: PassService,
    @Inject(EntitlementService) private ent: EntitlementService,
    @Inject(AnalyticsService) private analytics: AnalyticsService,
  ) {}

  // ------------------------------------------------------------ what is for sale

  async catalog(user: AuthUser, examCode: string) {
    const exam = await this.passes.exam(examCode);
    const [prices, settings, season] = await Promise.all([this.settings.prices(), this.settings.settings(), this.passes.seasonFor(exam.id)]);
    const today = lagosDay(this.clock.now());
    const seasonPrice = prices.season.amountKobo;
    const earlyOn = !!season?.earlyBirdUntil && !!season.earlyBirdPriceKobo && today <= season.earlyBirdUntil && season.earlyBirdPriceKobo < seasonPrice;
    return {
      exam: exam.code,
      currency: "NGN",
      plan: await this.ent.planFor(user.id, exam.id),
      passes: [
        { plan: "weekly", name: prices.weekly.name, priceKobo: prices.weekly.amountKobo, available: prices.weekly.active, days: prices.weekly.durationDays ?? 7 },
        {
          plan: "season",
          name: prices.season.name,
          priceKobo: earlyOn ? season!.earlyBirdPriceKobo! : seasonPrice,
          regularPriceKobo: seasonPrice,
          earlyBird: earlyOn ? { untilDay: season!.earlyBirdUntil } : null,
          available: prices.season.active && !!season,
          endsOn: season?.endsOn ?? null,
        },
      ],
      siblingDiscountPercent: settings.siblingDiscountPercent,
      upgradeCreditNote: "What you spent on Weekly Passes for this exam this season is deducted from the Season Pass.",
    };
  }

  /** What this user has right now, per exam. */
  async mine(user: AuthUser, examCode?: string) {
    const exam = examCode ? await this.passes.exam(examCode) : null;
    const rows = await all<{ plan: string; exam: string | null; starts_at: Date; expires_at: Date; status: string; source: string }>(
      this.db,
      `SELECT s.plan, e.code AS exam, s.starts_at, s.expires_at, s.status, s.source FROM subscriptions s LEFT JOIN exams e ON e.id = s.exam_id
       WHERE s.user_id = $1 AND s.status <> 'expired' AND s.expires_at > $2 ORDER BY s.expires_at DESC`,
      [user.id, this.clock.now()],
    );
    return { plan: await this.ent.planFor(user.id, exam?.id), passes: rows.map((r) => ({ plan: r.plan, exam: r.exam, startsAt: r.starts_at, expiresAt: r.expires_at, status: r.status, source: r.source })) };
  }

  // ------------------------------------------------------------ quote

  private async beneficiary(user: AuthUser, studentId: string | undefined, db: Db) {
    const target = studentId ?? user.id;
    if (target !== user.id) {
      if (!userCan(user, "billing:pay_for_child")) return forbidden("Only a linked parent can pay for another student.");
      const link = await one(db, "SELECT 1 FROM parent_links WHERE parent_id = $1 AND student_id = $2 AND status = 'active'", [user.id, target]);
      if (!link) return forbidden("That student is not linked to your account.");
    }
    const s = await one<{ id: string; nickname: string; status: string }>(db, "SELECT u.id, u.nickname, u.status FROM users u JOIN user_roles r ON r.user_id = u.id AND r.role = 'student' WHERE u.id = $1 AND u.deleted_at IS NULL", [target]);
    if (!s || s.status === "deleted") return notFound("student_not_found");
    return { id: s.id, nickname: s.nickname };
  }

  private async loadCoupon(code: string, db: Db) {
    const r = await one<{
      id: string; code: string; kind: "percent" | "fixed"; value: string | number; plans: string[]; exam_id: string | null; starts_at: Date | null; ends_at: Date | null;
      max_redemptions: number | null; per_user_limit: number; active: boolean;
    }>(db, "SELECT * FROM coupons WHERE code = $1", [normaliseCouponCode(code)]);
    if (!r) return null;
    const redeemed = Number((await one<{ n: string }>(db, "SELECT count(*)::text AS n FROM coupon_redemptions WHERE coupon_id = $1", [r.id]))!.n);
    return {
      id: r.id, code: r.code, kind: r.kind, value: Number(r.value), plans: r.plans, examId: r.exam_id, startsAt: r.starts_at, endsAt: r.ends_at,
      maxRedemptions: r.max_redemptions, redeemed, perUserLimit: r.per_user_limit, active: r.active,
    };
  }

  /** Sibling discount: a parent buying the same pass for a SECOND (or later) linked child. */
  private async siblingApplies(payerId: string, studentId: string, plan: PurchasablePlan, examId: string, db: Db): Promise<boolean> {
    if (payerId === studentId) return false;
    const r = await one(
      db,
      `SELECT 1 FROM payments p JOIN parent_links l ON l.parent_id = p.payer_id AND l.student_id = p.student_id AND l.status = 'active'
       WHERE p.payer_id = $1 AND p.student_id <> $2 AND p.plan = $3 AND p.exam_id = $4 AND p.purpose = 'pass'
         AND p.status IN ('success','partially_refunded') AND p.paid_at > $5 LIMIT 1`,
      [payerId, studentId, plan, examId, new Date(this.clock.now().getTime() - 365 * 86_400_000)],
    );
    return !!r;
  }

  private async context(user: AuthUser, req: QuoteRequest, db: Db = this.db): Promise<QuoteContext> {
    const exam = await this.passes.exam(req.exam, db);
    const student = await this.beneficiary(user, req.studentId, db);
    const [prices, settings, season] = await Promise.all([this.settings.prices(db), this.settings.settings(db), this.passes.seasonFor(exam.id, db)]);
    const price = prices[req.plan];
    if (!price.active) return conflict("plan_unavailable", "That pass is not on sale right now.");
    if (req.plan === "season" && !season) return conflict("no_active_season", "There is no season open for this exam yet.");
    if (await this.passes.hasSeasonPass(student.id, exam.id, db)) return conflict("already_have_pass", "This student already has a Season Pass for this exam.");

    const now = this.clock.now();
    const today = lagosDay(now);

    let coupon: QuoteContext["coupon"] = null;
    if (req.coupon && req.coupon.trim()) {
      coupon = await this.loadCoupon(req.coupon, db);
      const used = coupon ? Number((await one<{ n: string }>(db, "SELECT count(*)::text AS n FROM coupon_redemptions WHERE coupon_id = $1 AND user_id = $2", [coupon.id, user.id]))!.n) : 0;
      if (!coupon) return badRequest("coupon_invalid", "That code is not valid.", { reason: "unknown" });
      const problem = couponProblem(coupon, { plan: req.plan, examId: exam.id, now, usedByThisUser: used });
      if (problem) return badRequest("coupon_invalid", COUPON_MESSAGES[problem], { reason: problem });
    }

    const siblingApplied = await this.siblingApplies(user.id, student.id, req.plan, exam.id, db);

    // Weekly spend by the same payer, for the same student and exam, inside this season, minus refunds.
    let creditKobo = 0;
    let creditPaymentIds: string[] = [];
    if (req.plan === "season" && season) {
      const rows = await all<{ id: string; net: string | number }>(
        db,
        `SELECT id, amount_kobo - refunded_kobo AS net FROM payments
         WHERE purpose = 'pass' AND plan = 'weekly' AND status IN ('success','partially_refunded') AND credited_to IS NULL
           AND payer_id = $1 AND student_id = $2 AND exam_id = $3 AND paid_at >= $4 AND paid_at < $5 AND amount_kobo - refunded_kobo > 0`,
        [user.id, student.id, exam.id, lagosDayStart(season.startsOn), new Date(lagosDayStart(season.endsOn).getTime() + 86_400_000)],
      );
      creditKobo = rows.reduce((s, r) => s + Number(r.net), 0);
      creditPaymentIds = rows.map((r) => r.id);
    }

    const q = computeQuote({
      basePriceKobo: price.amountKobo,
      earlyBird: req.plan === "season" && season?.earlyBirdUntil && season.earlyBirdPriceKobo ? { priceKobo: season.earlyBirdPriceKobo, untilDay: season.earlyBirdUntil } : null,
      today,
      coupon: coupon ? { kind: coupon.kind, value: coupon.value } : null,
      siblingDiscountPercent: siblingApplied ? settings.siblingDiscountPercent : null,
      upgradeCreditKobo: creditKobo,
      minChargeKobo: settings.minChargeKobo,
    });
    const access = await this.passes.window(req.plan, student.id, exam.id, season, db);
    return { plan: req.plan, exam, student, season, quote: q, coupon, siblingApplied, creditPaymentIds, access };
  }

  async quote(user: AuthUser, req: QuoteRequest) {
    const c = await this.context(user, req);
    return {
      plan: c.plan,
      exam: c.exam.code,
      student: c.student,
      ...c.quote,
      coupon: c.coupon ? { code: c.coupon.code, applied: c.quote.discount.source === "coupon" } : null,
      siblingDiscountApplied: c.quote.discount.source === "sibling",
      accessUntil: c.access.expiresAt,
      summary: `${formatNaira(c.quote.netKobo)} for ${c.plan === "weekly" ? "7 days" : "the whole season"}`,
    };
  }

  // ------------------------------------------------------------ checkout

  gateway(name?: GatewayName): PaymentGateway {
    const wanted = name ?? this.config.PAYMENT_GATEWAY;
    const g = this.gateways[wanted] ?? this.gateways[wanted === "paystack" ? "flutterwave" : "paystack"];
    if (!g) return fail(503, "payments_unavailable", "Payments are not available right now. Please try again later.");
    return g;
  }

  newReference() {
    return `a1_${randomBytes(15).toString("hex")}`;
  }

  async payerEmail(userId: string): Promise<string> {
    const u = await one<{ email: string | null }>(this.db, "SELECT email FROM users WHERE id = $1", [userId]);
    return u?.email ?? `${userId.replace(/-/g, "")}@${this.config.PAYMENT_EMAIL_DOMAIN}`;
  }

  async checkout(user: AuthUser, req: QuoteRequest) {
    const gw = this.gateway();
    const c = await this.context(user, req);
    const reference = this.newReference();
    const q = c.quote;
    const row = (
      await this.db.query<{ id: string }>(
        `INSERT INTO payments (reference, purpose, payer_id, student_id, plan, exam_id, season_id, gateway, amount_kobo, list_kobo, early_bird,
                               discount_source, discount_kobo, coupon_id, credit_kobo, credit_payment_ids)
         VALUES ($1,'pass',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::uuid[]) RETURNING id`,
        [
          reference, user.id, c.student.id, c.plan, c.exam.id, c.season?.id ?? null, gw.name, q.netKobo, q.listKobo, q.earlyBirdApplied,
          q.discount.source, q.discount.kobo, q.discount.source === "coupon" ? c.coupon?.id ?? null : null, q.upgradeCreditKobo, c.creditPaymentIds,
        ],
      )
    ).rows[0]!;
    return this.startGateway(gw, row.id, reference, q.netKobo, user.id, { reference, plan: c.plan, exam: c.exam.code, student: c.student.id });
  }

  /** Ask the gateway for a checkout page. If it is down the payment is closed, so nothing dangles. */
  async startGateway(gw: PaymentGateway, paymentId: string, reference: string, amountKobo: Kobo, payerId: string, metadata: Record<string, string>) {
    try {
      const { checkoutUrl } = await gw.initialize({
        reference,
        amountKobo,
        email: await this.payerEmail(payerId),
        callbackUrl: `${this.config.PUBLIC_WEB_URL}/pay/return?reference=${encodeURIComponent(reference)}`,
        metadata,
      });
      await this.db.query("UPDATE payments SET checkout_url = $2 WHERE id = $1", [paymentId, checkoutUrl]);
      return { reference, checkoutUrl, amountKobo, status: "pending" as const, gateway: gw.name };
    } catch (e) {
      await this.db.query("UPDATE payments SET status = 'failed', flag_reason = $2 WHERE id = $1", [paymentId, e instanceof GatewayError ? e.message : "gateway error"]);
      return fail(502, "payment_provider_error", "We could not reach the payment provider. Nothing was charged. Please try again.");
    }
  }

  /** The payment gateway name a payment row is tied to must be configured to settle it. */
  gatewayByName(name: GatewayName): PaymentGateway | undefined {
    return this.gateways[name];
  }

  // ------------------------------------------------------------ reading payments

  private async rowFor(reference: string, db: Db = this.db): Promise<PaymentRow | undefined> {
    return one<PaymentRow>(db, `${SELECT_PAYMENT} WHERE p.reference = $1`, [reference]);
  }

  private canSee(user: AuthUser, p: PaymentRow): boolean {
    return p.payer_id === user.id || p.student_id === user.id || userCan(user, "admin:users:support");
  }

  async get(user: AuthUser, reference: string) {
    const p = await this.rowFor(reference);
    if (!p || !this.canSee(user, p)) return notFound("payment_not_found");
    return paymentView(p, true);
  }

  async listMine(user: AuthUser) {
    const rows = await all<PaymentRow>(this.db, `${SELECT_PAYMENT} WHERE p.payer_id = $1 OR p.student_id = $1 ORDER BY p.created_at DESC LIMIT 100`, [user.id]);
    return { payments: rows.map((r) => paymentView(r)) };
  }

  // ------------------------------------------------------------ webhooks (the source of truth)

  /** Returns a result for the HTTP layer; throws only for conditions where the provider should retry. */
  async handleWebhook(gatewayName: GatewayName, rawBody: Buffer | string | undefined, headers: Record<string, string | string[] | undefined>, body: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
    const gw = this.gateways[gatewayName];
    if (!gw) return { status: 404, body: { error: "unknown_gateway" } };
    // The exact bytes the provider signed. If they are missing we cannot verify, so we do not trust the request.
    if (!rawBody || !gw.verifyWebhook(rawBody, headers)) return { status: 401, body: { error: "invalid_signature" } };
    const event = gw.parseWebhook(body);
    if (!event) return { status: 200, body: { received: true, handled: false } };

    if (gw.reverifyWebhooks && event.type === "charge.success") {
      const v = await gw.verify(event.reference); // a failure here throws -> 5xx -> the provider retries
      if (v.status !== "success" || v.amountKobo !== event.amountKobo || (v.currency ?? "NGN") !== event.currency) {
        return { status: 200, body: { received: true, handled: false, reason: "not_confirmed_by_gateway" } };
      }
    }
    const outcome = await this.processEvent(gatewayName, event);
    return { status: 200, body: { received: true, outcome } };
  }

  /**
   * Apply one event to one payment, once. Everything happens in a single transaction under a row lock, so two
   * deliveries of the same event (or a webhook racing a client "verify") cannot both grant access.
   */
  async processEvent(gatewayName: GatewayName, event: WebhookEvent): Promise<string> {
    const result = await this.db.tx(async (tx) => {
      const seen = await one(tx, "SELECT 1 FROM payment_events WHERE gateway = $1 AND event_id = $2", [gatewayName, event.id]);
      if (seen) return { outcome: "duplicate" as const, fulfilled: null as PaymentRow | null };

      const p = await one<PaymentRow>(tx, "SELECT * FROM payments WHERE reference = $1 FOR UPDATE", [event.reference]);
      if (!p || p.gateway !== gatewayName) {
        await tx.query("INSERT INTO payment_events (gateway, event_id, reference, outcome, amount_kobo) VALUES ($1,$2,$3,'ignored',$4) ON CONFLICT DO NOTHING", [gatewayName, event.id, event.reference, event.amountKobo]);
        return { outcome: "ignored" as const, fulfilled: null };
      }

      const record: PaymentRecord = { reference: p.reference, expectedAmountKobo: Number(p.amount_kobo), currency: "NGN", status: p.status, processedEventIds: p.processed_event_ids };
      const r = settle(record, event);
      await tx.query("INSERT INTO payment_events (gateway, event_id, reference, outcome, amount_kobo) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING", [gatewayName, event.id, event.reference, r.outcome, event.amountKobo]);
      await tx.query(
        "UPDATE payments SET status = $2, flag_reason = $3, processed_event_ids = $4::text[], provider_id = COALESCE($5, provider_id) WHERE id = $1",
        [p.id, r.payment.status, r.payment.flagReason ?? null, r.payment.processedEventIds, event.providerId ?? null],
      );
      if (r.outcome !== "granted") return { outcome: r.outcome, fulfilled: null };

      const outcome = await this.fulfil(p, tx);
      return { outcome, fulfilled: outcome === "granted" ? p : null };
    });
    if (result.fulfilled) {
      await this.trackPurchase(result.fulfilled);
      await this.sendReceiptEmail(result.fulfilled.reference).catch(() => undefined);
    }
    return result.outcome;
  }

  /** A paid pass is a "purchase"; one bought by a student who had already paid for that exam before is also a "renewal". */
  private async trackPurchase(p: PaymentRow) {
    if (p.purpose !== "pass" || !p.student_id) return;
    const earlier = await one(this.db, "SELECT 1 FROM payments WHERE student_id = $1 AND exam_id = $2 AND id <> $3 AND status IN ('success','partially_refunded','refunded') AND paid_at IS NOT NULL LIMIT 1", [p.student_id, p.exam_id, p.id]);
    const props = { plan: p.plan, amountKobo: Number(p.amount_kobo) };
    await this.analytics.track("purchase", p.student_id, props);
    if (earlier) await this.analytics.track("renewal", p.student_id, props);
  }

  /** Money has arrived and matched. Give the student what they paid for (or mark the invoice paid). */
  private async fulfil(p: PaymentRow, tx: Db): Promise<"granted" | "flagged"> {
    const now = this.clock.now();
    const receiptNo = documentNumber("RCP", Number(lagosDay(now).slice(0, 4)), Number((await one<{ n: string }>(tx, "SELECT nextval('receipt_seq')::text AS n"))!.n));

    if (p.purpose === "school_invoice") {
      await tx.query("UPDATE payments SET paid_at = $2, receipt_no = $3 WHERE id = $1", [p.id, now, receiptNo]);
      await tx.query("UPDATE invoices SET status = 'paid', paid_at = $2, paid_method = 'card_link', paid_reference = $3 WHERE id = $1 AND status = 'issued'", [p.invoice_id, now, p.reference]);
      await tx.query("UPDATE school_licences SET status = 'active' WHERE id = (SELECT licence_id FROM invoices WHERE id = $1) AND status = 'pending'", [p.invoice_id]);
      return "granted";
    }

    const season = p.season_id ? await this.seasonById(p.season_id, tx) : null;
    if (p.plan === "season" && (!season || this.passes.seasonEnd(season) <= now)) {
      await tx.query("UPDATE payments SET status = 'flagged', flag_reason = 'The season ended before the payment was confirmed; refund it.' WHERE id = $1", [p.id]);
      return "flagged";
    }
    const grant = await this.passes.grant({ userId: p.student_id!, plan: p.plan!, examId: p.exam_id!, season, source: "payment", sourceRef: p.reference }, tx);
    await tx.query("UPDATE subscriptions SET payment_id = $2 WHERE id = $1", [grant.subscriptionId, p.id]);
    await tx.query("UPDATE payments SET subscription_id = $2, paid_at = $3, receipt_no = $4 WHERE id = $1", [p.id, grant.subscriptionId, now, receiptNo]);
    if (p.credit_payment_ids.length > 0) await tx.query("UPDATE payments SET credited_to = $2 WHERE id = ANY($1::uuid[]) AND credited_to IS NULL", [p.credit_payment_ids, p.id]);
    if (p.coupon_id) await tx.query("INSERT INTO coupon_redemptions (coupon_id, user_id, payment_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING", [p.coupon_id, p.payer_id, p.id]);
    return "granted";
  }

  private async seasonById(id: string, db: Db): Promise<SeasonRow | null> {
    const r = await one<{ id: string; exam_id: string; starts_on: Date | string; ends_on: Date | string; early_bird_until: Date | string | null; early_bird_price_kobo: string | number | null }>(
      db,
      "SELECT s.id, ed.exam_id, s.starts_on, s.ends_on, s.early_bird_until, s.early_bird_price_kobo FROM seasons s JOIN exam_editions ed ON ed.id = s.exam_edition_id WHERE s.id = $1",
      [id],
    );
    return r
      ? { id: r.id, examId: r.exam_id, startsOn: dayString(r.starts_on), endsOn: dayString(r.ends_on), earlyBirdUntil: r.early_bird_until ? dayString(r.early_bird_until) : null, earlyBirdPriceKobo: r.early_bird_price_kobo === null ? null : Number(r.early_bird_price_kobo) }
      : null;
  }

  /**
   * "I paid but nothing happened": the app asks us to check. WE ask the gateway (server to server); the
   * client's word is never used. It goes through exactly the same settlement path as a webhook.
   */
  async verifyAndSettle(user: AuthUser, reference: string) {
    const p = await this.rowFor(reference);
    if (!p || !this.canSee(user, p)) return notFound("payment_not_found");
    if (p.status === "pending" || p.status === "failed") {
      const gw = this.gateways[p.gateway];
      if (!gw) return fail(503, "payments_unavailable", "Payments are not available right now. Please try again later.");
      let v;
      try {
        v = await gw.verify(reference);
      } catch {
        return fail(502, "payment_provider_error", "We could not check with the payment provider just now. Please try again in a minute.");
      }
      if (v.status === "success" && v.amountKobo !== undefined) {
        await this.processEvent(p.gateway, { id: `verify:${reference}:success`, type: "charge.success", reference, amountKobo: v.amountKobo, currency: (v.currency ?? "NGN").toUpperCase(), providerId: v.providerId });
      } else if (v.status === "failed") {
        await this.processEvent(p.gateway, { id: `verify:${reference}:failed`, type: "charge.failed", reference, amountKobo: 0, currency: "NGN" });
      }
    }
    const after = (await this.rowFor(reference))!;
    return paymentView(after, true);
  }

  // ------------------------------------------------------------ receipts

  private async receiptData(user: AuthUser, reference: string) {
    const p = await this.rowFor(reference);
    if (!p || !this.canSee(user, p)) return notFound("payment_not_found");
    if (!p.receipt_no || !p.paid_at) return conflict("no_receipt", "There is no receipt until the payment is confirmed.");
    const lines: { label: string; amountKobo: Kobo }[] = [];
    let description: string;
    if (p.purpose === "school_invoice") {
      const inv = await one<{ number: string; description: string }>(this.db, "SELECT number, description FROM invoices WHERE id = $1", [p.invoice_id]);
      description = inv ? `School licence invoice ${inv.number}: ${inv.description}` : "School licence invoice";
      lines.push({ label: description, amountKobo: Number(p.amount_kobo) });
    } else {
      description = `${p.plan === "weekly" ? "Weekly Pass" : "Season Pass"} - ${p.exam_code}`;
      lines.push({ label: description, amountKobo: Number(p.list_kobo) });
      if (Number(p.discount_kobo) > 0) lines.push({ label: p.discount_source === "sibling" ? "Sibling discount" : "Coupon discount", amountKobo: -Number(p.discount_kobo) });
      if (Number(p.credit_kobo) > 0) lines.push({ label: "Weekly Pass spending already paid this season", amountKobo: -Number(p.credit_kobo) });
    }
    return {
      receiptNo: p.receipt_no,
      reference: p.reference,
      paidAt: p.paid_at,
      status: p.status,
      payer: p.payer_nickname ?? "",
      student: p.student_nickname ?? null,
      lines,
      totalKobo: Number(p.amount_kobo),
      refundedKobo: Number(p.refunded_kobo),
      currency: "NGN" as const,
      gateway: p.gateway,
    };
  }

  receipt(user: AuthUser, reference: string) {
    return this.receiptData(user, reference);
  }

  async receiptPdf(user: AuthUser, reference: string) {
    const r = await this.receiptData(user, reference);
    const content = await renderDocumentPdf({
      kind: "Receipt",
      number: r.receiptNo,
      date: lagosDay(new Date(r.paidAt)),
      party: r.payer,
      lines: r.lines.map((l) => ({ label: l.label, amount: ngn(l.amountKobo) })),
      totalLabel: "Total paid",
      total: ngn(r.totalKobo),
      status: r.status === "success" ? "Paid" : r.status.replace("_", " "),
      footnotes: [`Payment reference: ${r.reference}`, r.refundedKobo > 0 ? `Refunded: ${ngn(r.refundedKobo)}` : "", "Readefined Solutions - A1 Squad. Thank you for learning with us."].filter(Boolean),
    });
    return { content, filename: `${r.receiptNo}.pdf`, contentType: "application/pdf" };
  }

  private async sendReceiptEmail(reference: string) {
    const p = await this.rowFor(reference);
    if (!p) return;
    const u = await one<{ email: string | null }>(this.db, "SELECT email FROM users WHERE id = $1", [p.payer_id]);
    if (!u?.email) return;
    await this.email.send(u.email, `Your A1 Squad receipt ${p.receipt_no ?? ""}`.trim(), `Thank you. We received ${formatNaira(Number(p.amount_kobo))}. Your receipt number is ${p.receipt_no}. You can download it in the app.`);
  }
}
