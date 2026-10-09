import { Inject, Injectable } from "@nestjs/common";
import { Kobo, PurchasablePlan, commissionKobo, formatVoucherCode, generateVoucherCode, hashVoucherCode, lagosDay, normaliseVoucherCode } from "@a1/core";
import { DB, Db, all, one } from "../../db/db";
import { AuthUser } from "../../common/auth";
import { AuditService } from "../../common/audit.service";
import { CLOCK, CONFIG, AppConfig, Clock } from "../../common/platform";
import { badRequest, conflict, fail, notFound } from "../../common/errors";
import { BillingSettingsService } from "./billing-settings.service";
import { PassService } from "./pass.service";

interface VoucherRow {
  id: string;
  batch_id: string;
  status: "available" | "sold" | "redeemed" | "void";
  commission_kobo: string | number | null;
  plan: PurchasablePlan;
  exam_id: string | null;
  face_value_kobo: string | number;
  reseller_id: string | null;
  expires_on: Date | string | null;
}

/**
 * Voucher codes (R1.10): sold by resellers or given out by the team, redeemed by students.
 * Codes are shown once, when a batch is created, and stored only as keyed hashes.
 */
@Injectable()
export class VoucherService {
  constructor(
    @Inject(DB) private db: Db,
    @Inject(CLOCK) private clock: Clock,
    @Inject(CONFIG) private config: AppConfig,
    @Inject(AuditService) private audit: AuditService,
    @Inject(BillingSettingsService) private settings: BillingSettingsService,
    @Inject(PassService) private passes: PassService,
  ) {}

  private pepper() {
    return this.config.VOUCHER_PEPPER ?? `${this.config.OTP_PEPPER}:voucher`;
  }
  private hash(code: string) {
    return hashVoucherCode(code, this.pepper());
  }

  // ------------------------------------------------------------ admin: batches

  async createBatch(actor: AuthUser, b: { name: string; plan: PurchasablePlan; exam?: string; faceValueKobo?: Kobo; resellerId?: string; expiresOn?: string; quantity: number }, ip?: string) {
    const exam = b.exam ? await this.passes.exam(b.exam) : null;
    if (b.resellerId) {
      const r = await one(this.db, "SELECT 1 FROM user_roles WHERE user_id = $1 AND role = 'reseller' AND verified_at IS NOT NULL", [b.resellerId]);
      if (!r) return badRequest("reseller_not_found", "That user is not a verified reseller.");
    }
    const prices = await this.settings.prices();
    const face = b.faceValueKobo ?? prices[b.plan].amountKobo;
    return this.db.tx(async (tx) => {
      const batch = (
        await tx.query<{ id: string }>(
          "INSERT INTO voucher_batches (name, plan, exam_id, face_value_kobo, reseller_id, expires_on, quantity, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id",
          [b.name, b.plan, exam?.id ?? null, face, b.resellerId ?? null, b.expiresOn ?? null, b.quantity, actor.id],
        )
      ).rows[0]!;
      const codes: string[] = [];
      while (codes.length < b.quantity) {
        const code = generateVoucherCode();
        const inserted = await tx.query<{ id: string }>(
          "INSERT INTO vouchers (batch_id, code_hash, code_hint) VALUES ($1,$2,$3) ON CONFLICT (code_hash) DO NOTHING RETURNING id",
          [batch.id, this.hash(code), code.slice(-4)],
        );
        if (inserted.rows.length > 0) codes.push(code);
      }
      await this.audit.record(actor, "admin:vouchers:manage", { type: "voucher_batch", id: batch.id }, { after: { ...b, faceValueKobo: face } }, ip, tx);
      // The only time the plain codes exist outside the people who will print them.
      return { batchId: batch.id, plan: b.plan, exam: b.exam ?? null, faceValueKobo: face, codes: codes.map(formatVoucherCode) };
    });
  }

  async listBatches() {
    const rows = await all<Record<string, unknown>>(
      this.db,
      `SELECT b.id, b.name, b.plan, e.code AS exam, b.face_value_kobo, b.reseller_id, u.nickname AS reseller, b.expires_on, b.quantity, b.created_at,
              count(*) FILTER (WHERE v.status = 'available') AS available, count(*) FILTER (WHERE v.status = 'sold') AS sold,
              count(*) FILTER (WHERE v.status = 'redeemed') AS redeemed, count(*) FILTER (WHERE v.status = 'void') AS void
       FROM voucher_batches b LEFT JOIN exams e ON e.id = b.exam_id LEFT JOIN users u ON u.id = b.reseller_id JOIN vouchers v ON v.batch_id = b.id
       GROUP BY b.id, e.code, u.nickname ORDER BY b.created_at DESC`,
    );
    return {
      batches: rows.map((r) => ({
        id: r.id, name: r.name, plan: r.plan, exam: r.exam, faceValueKobo: Number(r.face_value_kobo), reseller: r.reseller_id ? { id: r.reseller_id, nickname: r.reseller } : null,
        expiresOn: r.expires_on, quantity: r.quantity, createdAt: r.created_at,
        counts: { available: Number(r.available), sold: Number(r.sold), redeemed: Number(r.redeemed), void: Number(r.void) },
      })),
    };
  }

  async batchVouchers(batchId: string) {
    const rows = await all<Record<string, unknown>>(this.db, "SELECT id, code_hint, status, sold_at, redeemed_at, redeemed_by FROM vouchers WHERE batch_id = $1 ORDER BY created_at, id", [batchId]);
    return { vouchers: rows.map((r) => ({ id: r.id, hint: `...${r.code_hint}`, status: r.status, soldAt: r.sold_at, redeemedAt: r.redeemed_at })) };
  }

  async voidVoucher(actor: AuthUser, id: string, reason: string, ip?: string) {
    return this.db.tx(async (tx) => {
      const v = await one<{ status: string }>(tx, "SELECT status FROM vouchers WHERE id = $1 FOR UPDATE", [id]);
      if (!v) return notFound("voucher_not_found");
      if (v.status === "redeemed") return conflict("voucher_used", "A redeemed voucher cannot be voided.");
      // a voided voucher earns no commission
      await tx.query("UPDATE vouchers SET status = 'void', voided_reason = $2, commission_kobo = NULL, commission_at = NULL WHERE id = $1", [id, reason]);
      await this.audit.record(actor, "admin:vouchers:manage", { type: "voucher", id }, { before: { status: v.status }, after: { status: "void", reason } }, ip, tx);
      return { id, status: "void" as const };
    });
  }

  // ------------------------------------------------------------ student: redeem

  async redeem(user: AuthUser, input: { code: string; exam?: string }) {
    const code = normaliseVoucherCode(input.code);
    if (!code) return fail(404, "voucher_invalid", "That code is not valid. Check it and try again.");
    const now = this.clock.now();
    return this.db.tx(async (tx) => {
      const v = await one<VoucherRow>(
        tx,
        `SELECT v.id, v.batch_id, v.status, v.commission_kobo, b.plan, b.exam_id, b.face_value_kobo, b.reseller_id, b.expires_on
         FROM vouchers v JOIN voucher_batches b ON b.id = v.batch_id WHERE v.code_hash = $1 FOR UPDATE OF v`,
        [this.hash(code)],
      );
      if (!v || v.status === "void") return fail(404, "voucher_invalid", "That code is not valid. Check it and try again.");
      if (v.status === "redeemed") return fail(409, "voucher_used", "That code has already been used.");
      if (v.expires_on && lagosDay(now) > (typeof v.expires_on === "string" ? v.expires_on.slice(0, 10) : v.expires_on.toISOString().slice(0, 10))) return fail(410, "voucher_expired", "That code has expired.");

      let examId = v.exam_id;
      const requested = input.exam ? await this.passes.exam(input.exam, tx) : null;
      if (examId && requested && requested.id !== examId) return badRequest("voucher_wrong_exam", "That code is for a different exam.");
      examId = examId ?? requested?.id ?? null;
      if (!examId) return badRequest("exam_required", "Choose which exam this code is for.");

      if (v.plan === "season" && (await this.passes.hasSeasonPass(user.id, examId, tx))) return conflict("already_have_pass", "You already have a Season Pass for this exam. Keep this code for later.");
      const season = v.plan === "season" ? await this.passes.seasonFor(examId, tx) : null;
      const grant = await this.passes.grant({ userId: user.id, plan: v.plan, examId, season, source: "voucher", sourceRef: `voucher:${v.id}` }, tx);

      // A voucher that was never marked sold still earns its reseller's commission when it is used.
      let commission: Kobo | null = null;
      if (v.reseller_id && v.commission_kobo === null) {
        commission = commissionKobo(Number(v.face_value_kobo), (await this.settings.settings(tx)).resellerCommissionRate);
      }
      await tx.query(
        `UPDATE vouchers SET status = 'redeemed', redeemed_at = $2, redeemed_by = $3, subscription_id = $4,
                sold_at = COALESCE(sold_at, $2), sold_by = COALESCE(sold_by, $5),
                commission_kobo = COALESCE(commission_kobo, $6), commission_at = CASE WHEN commission_kobo IS NULL AND $6::bigint IS NOT NULL THEN $2 ELSE commission_at END
         WHERE id = $1`,
        [v.id, now, user.id, grant.subscriptionId, v.reseller_id, commission],
      );
      const exam = (await one<{ code: string }>(tx, "SELECT code FROM exams WHERE id = $1", [examId]))!;
      return { plan: v.plan, exam: exam.code, startsAt: grant.startsAt, expiresAt: grant.expiresAt };
    });
  }

  // ------------------------------------------------------------ reseller

  async markSold(reseller: AuthUser, rawCode: string) {
    const code = normaliseVoucherCode(rawCode);
    if (!code) return fail(404, "voucher_invalid", "That code is not valid.");
    return this.db.tx(async (tx) => {
      const v = await one<VoucherRow>(
        tx,
        `SELECT v.id, v.batch_id, v.status, v.commission_kobo, b.plan, b.exam_id, b.face_value_kobo, b.reseller_id, b.expires_on
         FROM vouchers v JOIN voucher_batches b ON b.id = v.batch_id WHERE v.code_hash = $1 FOR UPDATE OF v`,
        [this.hash(code)],
      );
      // a reseller can only touch their own stock, and cannot learn whether other codes exist
      if (!v || v.reseller_id !== reseller.id) return fail(404, "voucher_invalid", "That code is not in your stock.");
      if (v.status === "void") return conflict("voucher_void", "That code was cancelled.");
      if (v.status === "redeemed" || v.status === "sold") return conflict("voucher_already_sold", "That code is already marked as sold.");
      const now = this.clock.now();
      const s = await this.settings.settings(tx);
      const commission = s.commissionBasis === "sold" ? commissionKobo(Number(v.face_value_kobo), s.resellerCommissionRate) : null;
      await tx.query("UPDATE vouchers SET status = 'sold', sold_at = $2, sold_by = $3, commission_kobo = $4, commission_at = CASE WHEN $4::bigint IS NULL THEN NULL ELSE $2::timestamptz END WHERE id = $1", [v.id, now, reseller.id, commission]);
      return { status: "sold" as const, commissionKobo: commission };
    });
  }

  async resellerStock(reseller: AuthUser) {
    const rows = await all<Record<string, unknown>>(
      this.db,
      `SELECT v.id, v.code_hint, v.status, v.sold_at, v.redeemed_at, b.name AS batch, b.plan, e.code AS exam
       FROM vouchers v JOIN voucher_batches b ON b.id = v.batch_id LEFT JOIN exams e ON e.id = b.exam_id
       WHERE b.reseller_id = $1 ORDER BY b.created_at DESC, v.created_at, v.id`,
      [reseller.id],
    );
    return { vouchers: rows.map((r) => ({ id: r.id, hint: `...${r.code_hint}`, status: r.status, batch: r.batch, plan: r.plan, exam: r.exam, soldAt: r.sold_at, redeemedAt: r.redeemed_at })) };
  }

  // ------------------------------------------------------------ commission

  async commission(resellerId: string, range: { from?: string; to?: string } = {}) {
    const from = range.from ? new Date(`${range.from}T00:00:00+01:00`) : new Date(0);
    const to = range.to ? new Date(new Date(`${range.to}T00:00:00+01:00`).getTime() + 86_400_000) : new Date("9999-01-01");
    const [period, byBatch, totals, paid, who] = await Promise.all([
      one<{ n: string; k: string }>(this.db, "SELECT count(*)::text AS n, COALESCE(sum(v.commission_kobo),0)::text AS k FROM vouchers v JOIN voucher_batches b ON b.id = v.batch_id WHERE b.reseller_id = $1 AND v.commission_kobo IS NOT NULL AND v.commission_at >= $2 AND v.commission_at < $3", [resellerId, from, to]),
      all<{ name: string; n: string; k: string }>(this.db, "SELECT b.name, count(*)::text AS n, COALESCE(sum(v.commission_kobo),0)::text AS k FROM vouchers v JOIN voucher_batches b ON b.id = v.batch_id WHERE b.reseller_id = $1 AND v.commission_kobo IS NOT NULL AND v.commission_at >= $2 AND v.commission_at < $3 GROUP BY b.name ORDER BY b.name", [resellerId, from, to]),
      one<{ k: string }>(this.db, "SELECT COALESCE(sum(v.commission_kobo),0)::text AS k FROM vouchers v JOIN voucher_batches b ON b.id = v.batch_id WHERE b.reseller_id = $1 AND v.commission_kobo IS NOT NULL", [resellerId]),
      one<{ k: string }>(this.db, "SELECT COALESCE(sum(amount_kobo),0)::text AS k FROM commission_payouts WHERE reseller_id = $1", [resellerId]),
      one<{ nickname: string }>(this.db, "SELECT nickname FROM users WHERE id = $1", [resellerId]),
    ]);
    const settings = await this.settings.settings();
    const earnedAll = Number(totals!.k);
    const paidAll = Number(paid!.k);
    return {
      reseller: { id: resellerId, nickname: who?.nickname ?? null },
      basis: settings.commissionBasis,
      rate: settings.resellerCommissionRate,
      period: { from: range.from ?? null, to: range.to ?? null, vouchers: Number(period!.n), commissionKobo: Number(period!.k) },
      byBatch: byBatch.map((r) => ({ batch: r.name, vouchers: Number(r.n), commissionKobo: Number(r.k) })),
      earnedKobo: earnedAll,
      paidOutKobo: paidAll,
      balanceKobo: earnedAll - paidAll,
    };
  }

  async recordPayout(actor: AuthUser, p: { resellerId: string; amountKobo: Kobo; reference?: string; note?: string }, ip?: string) {
    const c = await this.commission(p.resellerId);
    if (p.amountKobo > c.balanceKobo) return badRequest("payout_exceeds_balance", `This reseller is owed ${c.balanceKobo} kobo.`);
    return this.db.tx(async (tx) => {
      const row = (await tx.query<{ id: string }>("INSERT INTO commission_payouts (reseller_id, amount_kobo, reference, note, recorded_by) VALUES ($1,$2,$3,$4,$5) RETURNING id", [p.resellerId, p.amountKobo, p.reference ?? null, p.note ?? null, actor.id])).rows[0]!;
      await this.audit.record(actor, "admin:vouchers:manage", { type: "commission_payout", id: row.id }, { after: p }, ip, tx);
      return { id: row.id, balanceKobo: c.balanceKobo - p.amountKobo };
    });
  }

  /** Every reseller with something owed or paid, for the finance view. */
  async commissionSummary() {
    const rows = await all<{ id: string }>(this.db, "SELECT DISTINCT b.reseller_id AS id FROM voucher_batches b WHERE b.reseller_id IS NOT NULL");
    return { resellers: await Promise.all(rows.map((r) => this.commission(r.id))) };
  }
}
