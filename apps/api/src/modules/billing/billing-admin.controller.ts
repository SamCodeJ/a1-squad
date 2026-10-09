import { Body, Controller, Get, HttpCode, Inject, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req, Res } from "@nestjs/common";
import { DEPTH_FEATURES } from "@a1/core";
import { z } from "zod";
import { Authorize, AuthUser, CurrentUser } from "../../common/auth";
import { forbidden, parse } from "../../common/errors";
import { BillingAdminService } from "./billing-admin.service";
import { SchoolBillingService } from "./school-billing.service";
import { VoucherService } from "./voucher.service";

const uuid = new ParseUUIDPipe();
const plan = z.enum(["weekly", "season"]);
const exam = z.enum(["UTME", "WASSCE", "NECO", "POST_UTME"]);
const kobo = z.number().int().min(10_000).max(100_000_000_00);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const reference = z.string().regex(/^[A-Za-z0-9_-]{8,80}$/);
const ip = (req: { ip?: string }) => req.ip;

// only real depth features can be named: growth features (sharing, groups, leaderboards...) cannot be switched off here
const depthKeys = z.object(Object.fromEntries(DEPTH_FEATURES.map((f) => [f, z.boolean().optional()]))).strict();
const limitPlan = z
  .object({
    dailyDrillQuestions: z.number().int().min(0).max(10_000).nullable().optional(),
    mocksPerMonth: z.number().int().min(0).max(1000).nullable().optional(),
    topicReportTopics: z.number().int().min(0).max(1000).nullable().optional(),
    depth: depthKeys.optional(),
  })
  .strict();
const limitsBody = z.object({ free: limitPlan.optional(), weekly: limitPlan.optional(), season: limitPlan.optional(), school: limitPlan.optional() }).strict();

type FileRes = { setHeader(k: string, v: string): void; end(b: Buffer): void };
const sendFile = (res: FileRes, f: { content: Buffer; filename: string; contentType: string }) => {
  res.setHeader("Content-Type", f.contentType);
  res.setHeader("Content-Disposition", `attachment; filename="${f.filename}"`);
  res.setHeader("Cache-Control", "private, no-store");
  res.end(f.content);
};

/** Plans, prices, limits, seasons, coupons, payments, refunds (admin). */
@Controller("admin")
export class BillingAdminController {
  constructor(@Inject(BillingAdminService) private admin: BillingAdminService, @Inject(SchoolBillingService) private schools: SchoolBillingService, @Inject(VoucherService) private vouchers: VoucherService) {}

  @Authorize("admin:plans:write")
  @Get("billing/overview")
  overview() {
    return this.admin.overview();
  }

  @Authorize("admin:pricing:write")
  @Put("billing/prices/:plan")
  setPrice(@CurrentUser() u: AuthUser, @Param("plan") p: string, @Body() body: unknown, @Req() req: { ip?: string }) {
    const b = parse(z.object({ name: z.string().min(3).max(60).optional(), amountKobo: kobo, durationDays: z.number().int().min(1).max(400).nullable().optional(), active: z.boolean().optional() }), body);
    return this.admin.setPrice(u, parse(plan, p), b, ip(req));
  }

  @Authorize("admin:plans:write")
  @Put("billing/limits")
  setLimits(@CurrentUser() u: AuthUser, @Body() body: unknown, @Req() req: { ip?: string }) {
    return this.admin.setLimits(u, parse(limitsBody, body) as never, ip(req));
  }

  @Authorize("admin:plans:write")
  @Put("billing/settings")
  setSettings(@CurrentUser() u: AuthUser, @Body() body: unknown, @Req() req: { ip?: string }) {
    const b = parse(
      z
        .object({
          minChargeKobo: kobo.optional(),
          siblingDiscountPercent: z.number().int().min(0).max(90).optional(),
          resellerCommissionRate: z.number().min(0).max(0.5).optional(),
          commissionBasis: z.enum(["sold", "redeemed"]).optional(),
          schoolPricePerStudentKobo: z.number().int().min(100_00).max(10_000_000_00).optional(),
        })
        .strict(),
      body,
    );
    return this.admin.setSettings(u, b, ip(req));
  }

  // ---- seasons
  @Authorize("admin:plans:write")
  @Post("seasons")
  createSeason(@CurrentUser() u: AuthUser, @Body() body: unknown, @Req() req: { ip?: string }) {
    const b = parse(z.object({ exam, startsOn: day, endsOn: day, earlyBirdUntil: day.nullable().optional(), earlyBirdPriceKobo: kobo.nullable().optional() }), body);
    return this.admin.createSeason(u, b, ip(req));
  }

  @Authorize("admin:plans:write")
  @Patch("seasons/:id")
  updateSeason(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string, @Body() body: unknown, @Req() req: { ip?: string }) {
    const b = parse(z.object({ startsOn: day.optional(), endsOn: day.optional(), earlyBirdUntil: day.nullable().optional(), earlyBirdPriceKobo: kobo.nullable().optional() }), body);
    return this.admin.updateSeason(u, id, b, ip(req));
  }

  // ---- coupons
  @Authorize("admin:pricing:write")
  @Get("coupons")
  coupons() {
    return this.admin.listCoupons();
  }

  @Authorize("admin:pricing:write")
  @Post("coupons")
  createCoupon(@CurrentUser() u: AuthUser, @Body() body: unknown, @Req() req: { ip?: string }) {
    const b = parse(
      z.object({
        code: z.string().min(3).max(32),
        kind: z.enum(["percent", "fixed"]),
        value: z.number().int().min(1).max(100_000_000_00),
        plans: z.array(plan).max(2).optional(),
        exam: exam.optional(),
        startsAt: z.coerce.date().optional(),
        endsAt: z.coerce.date().optional(),
        maxRedemptions: z.number().int().min(1).optional(),
        perUserLimit: z.number().int().min(1).max(100).optional(),
        note: z.string().max(200).optional(),
      }),
      body,
    );
    return this.admin.createCoupon(u, b, ip(req));
  }

  @Authorize("admin:pricing:write")
  @Patch("coupons/:id")
  updateCoupon(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string, @Body() body: unknown, @Req() req: { ip?: string }) {
    const b = parse(z.object({ active: z.boolean().optional(), endsAt: z.coerce.date().nullable().optional(), maxRedemptions: z.number().int().min(1).nullable().optional(), note: z.string().max(200).nullable().optional() }), body);
    return this.admin.updateCoupon(u, id, b, ip(req));
  }

  // ---- payments
  @Authorize("admin:users:support")
  @Get("payments")
  payments(@Query() q: Record<string, string>) {
    const f = parse(
      z.object({
        status: z.enum(["pending", "success", "failed", "flagged", "refunded", "partially_refunded"]).optional(),
        reference: reference.optional(),
        payerId: z.string().uuid().optional(),
        studentId: z.string().uuid().optional(),
        limit: z.coerce.number().int().min(1).max(200).optional(),
      }),
      q,
    );
    return this.admin.listPayments(f);
  }

  @Authorize("admin:users:support")
  @Get("payments/:reference")
  payment(@Param("reference") r: string) {
    return this.admin.getPayment(parse(reference, r));
  }

  @Authorize("admin:refunds:process")
  @Post("payments/:reference/refund")
  refund(@CurrentUser() u: AuthUser, @Param("reference") r: string, @Body() body: unknown, @Req() req: { ip?: string }) {
    const b = parse(z.object({ amountKobo: z.number().int().min(1).optional(), reason: z.string().min(3).max(500), recordOnly: z.boolean().optional() }), body);
    return this.admin.refund(u, parse(reference, r), b, ip(req));
  }

  @Authorize("admin:users:support")
  @Post("grants")
  grant(@CurrentUser() u: AuthUser, @Body() body: unknown, @Req() req: { ip?: string }) {
    const b = parse(z.object({ studentId: z.string().uuid(), plan, exam, reason: z.string().min(3).max(300) }), body);
    return this.admin.grantPass(u, b, ip(req));
  }

  // ---- vouchers and commission
  @Authorize("admin:vouchers:manage")
  @Post("voucher-batches")
  createBatch(@CurrentUser() u: AuthUser, @Body() body: unknown, @Req() req: { ip?: string }) {
    const b = parse(
      z.object({
        name: z.string().min(3).max(80),
        plan,
        exam: exam.optional(),
        faceValueKobo: z.number().int().min(0).optional(),
        resellerId: z.string().uuid().optional(),
        expiresOn: day.optional(),
        quantity: z.number().int().min(1).max(5000),
      }),
      body,
    );
    return this.vouchers.createBatch(u, b, ip(req));
  }

  @Authorize("admin:vouchers:manage")
  @Get("voucher-batches")
  batches() {
    return this.vouchers.listBatches();
  }

  @Authorize("admin:vouchers:manage")
  @Get("voucher-batches/:id/vouchers")
  batchVouchers(@Param("id", uuid) id: string) {
    return this.vouchers.batchVouchers(id);
  }

  @Authorize("admin:vouchers:manage")
  @Post("vouchers/:id/void")
  @HttpCode(200)
  voidVoucher(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string, @Body() body: unknown, @Req() req: { ip?: string }) {
    return this.vouchers.voidVoucher(u, id, parse(z.object({ reason: z.string().min(3).max(200) }), body).reason, ip(req));
  }

  @Authorize("admin:vouchers:manage")
  @Get("commission")
  commissionSummary() {
    return this.vouchers.commissionSummary();
  }

  @Authorize("admin:vouchers:manage")
  @Get("commission/:resellerId")
  commission(@Param("resellerId", uuid) id: string, @Query() q: Record<string, string>) {
    return this.vouchers.commission(id, parse(z.object({ from: day.optional(), to: day.optional() }), q));
  }

  @Authorize("admin:vouchers:manage")
  @Post("commission/payouts")
  payout(@CurrentUser() u: AuthUser, @Body() body: unknown, @Req() req: { ip?: string }) {
    const b = parse(z.object({ resellerId: z.string().uuid(), amountKobo: z.number().int().min(1), reference: z.string().max(80).optional(), note: z.string().max(200).optional() }), body);
    return this.vouchers.recordPayout(u, b, ip(req));
  }

  // ---- school licences and invoices
  @Authorize("admin:schools:manage")
  @Post("licences")
  createLicence(@CurrentUser() u: AuthUser, @Body() body: unknown, @Req() req: { ip?: string }) {
    const b = parse(
      z.object({
        schoolId: z.string().uuid(),
        seats: z.number().int().min(1).max(100_000),
        cycle: z.enum(["term", "year"]),
        periodStart: day,
        periodEnd: day,
        pricePerSeatKobo: z.number().int().min(10_000).optional(),
        pilotWaiver: z.boolean().optional(),
        activateNow: z.boolean().optional(),
        dueOn: day.optional(),
        note: z.string().max(300).optional(),
      }),
      body,
    );
    return this.schools.createLicence(u, b, ip(req));
  }

  @Authorize("admin:schools:manage")
  @Get("licences")
  licences() {
    return this.schools.listLicences();
  }

  @Authorize("admin:schools:manage")
  @Get("invoices")
  invoices() {
    return this.schools.listInvoices();
  }

  @Authorize("admin:schools:manage")
  @Post("invoices/:id/mark-paid")
  @HttpCode(200)
  markPaid(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string, @Body() body: unknown, @Req() req: { ip?: string }) {
    const b = parse(z.object({ method: z.enum(["bank_transfer", "cash", "other"]), reference: z.string().max(80).optional() }), body);
    return this.schools.markPaid(u, id, b, ip(req));
  }

  @Authorize("admin:schools:manage")
  @Post("invoices/:id/void")
  @HttpCode(200)
  voidInvoice(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string, @Body() body: unknown, @Req() req: { ip?: string }) {
    return this.schools.voidInvoice(u, id, parse(z.object({ reason: z.string().min(3).max(300) }), body).reason, ip(req));
  }
}

/** What a school admin sees and does about their own licence. */
@Controller("school")
export class SchoolBillingController {
  constructor(@Inject(SchoolBillingService) private schools: SchoolBillingService) {}

  @Authorize("school:licence:manage")
  @Get("licences")
  licences(@CurrentUser() u: AuthUser) {
    return this.schools.listLicences(this.schools.schoolIds(u));
  }

  @Authorize("school:licence:manage")
  @Get("invoices")
  invoices(@CurrentUser() u: AuthUser) {
    return this.schools.listInvoices(this.schools.schoolIds(u));
  }

  @Authorize("school:licence:manage")
  @Get("invoices/:id/pdf")
  async pdf(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string, @Res() res: FileRes) {
    sendFile(res, await this.schools.invoicePdf(u, id));
  }

  @Authorize("school:licence:manage")
  @Post("invoices/:id/pay")
  pay(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string, @Req() req: { ip?: string }) {
    return this.schools.createPayLink(u, id, ip(req));
  }
}

/** Resellers see only their own stock and earnings. */
@Controller("reseller")
export class ResellerController {
  constructor(@Inject(VoucherService) private vouchers: VoucherService) {}

  @Authorize("reseller:vouchers:sell")
  @Get("vouchers")
  stock(@CurrentUser() u: AuthUser) {
    return this.vouchers.resellerStock(u);
  }

  @Authorize("reseller:vouchers:sell")
  @Post("vouchers/sold")
  @HttpCode(200)
  sold(@CurrentUser() u: AuthUser, @Body() body: unknown) {
    return this.vouchers.markSold(u, parse(z.object({ code: z.string().min(8).max(40) }), body).code);
  }

  @Authorize("reseller:commission:read")
  @Get("commission")
  commission(@CurrentUser() u: AuthUser, @Query() q: Record<string, string>) {
    if (!u.roles.some((r) => r.role === "reseller" && r.verified)) return forbidden();
    return this.vouchers.commission(u.id, parse(z.object({ from: day.optional(), to: day.optional() }), q));
  }
}
