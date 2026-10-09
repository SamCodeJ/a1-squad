import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query, Req, Res } from "@nestjs/common";
import { z } from "zod";
import { AnyUser, AuthUser, CurrentUser, Public, RateLimited } from "../../common/auth";
import { fail, parse } from "../../common/errors";
import { BillingService } from "./billing.service";
import { VoucherService } from "./voucher.service";

const exam = z.enum(["UTME", "WASSCE", "NECO", "POST_UTME"]);
const plan = z.enum(["weekly", "season"]);
const quoteBody = z.object({ plan, exam, studentId: z.string().uuid().optional(), coupon: z.string().max(40).optional() });
const reference = z.string().regex(/^[A-Za-z0-9_-]{8,80}$/);

type Res_ = { setHeader(k: string, v: string): void; end(b: Buffer): void };

@Controller()
export class BillingController {
  constructor(@Inject(BillingService) private billing: BillingService, @Inject(VoucherService) private vouchers: VoucherService) {}

  @AnyUser()
  @Get("billing/plans")
  plans(@CurrentUser() u: AuthUser, @Query("exam") e: string) {
    return this.billing.catalog(u, parse(exam, e));
  }

  @AnyUser()
  @Get("billing/me")
  mine(@CurrentUser() u: AuthUser, @Query("exam") e?: string) {
    return this.billing.mine(u, e ? parse(exam, e) : undefined);
  }

  @AnyUser()
  @RateLimited("checkout")
  @Post("billing/quote")
  quote(@CurrentUser() u: AuthUser, @Body() body: unknown) {
    return this.billing.quote(u, parse(quoteBody, body));
  }

  @AnyUser()
  @RateLimited("checkout")
  @Post("billing/checkout")
  checkout(@CurrentUser() u: AuthUser, @Body() body: unknown) {
    return this.billing.checkout(u, parse(quoteBody, body));
  }

  @AnyUser()
  @Get("billing/payments")
  list(@CurrentUser() u: AuthUser) {
    return this.billing.listMine(u);
  }

  @AnyUser()
  @Get("billing/payments/:reference")
  get(@CurrentUser() u: AuthUser, @Param("reference") r: string) {
    return this.billing.get(u, parse(reference, r));
  }

  /** The app calls this when the student returns from the payment page and the webhook has not arrived yet. */
  @AnyUser()
  @RateLimited("checkout")
  @Post("billing/payments/:reference/verify")
  @HttpCode(200)
  verify(@CurrentUser() u: AuthUser, @Param("reference") r: string) {
    return this.billing.verifyAndSettle(u, parse(reference, r));
  }

  @AnyUser()
  @Get("billing/payments/:reference/receipt")
  receipt(@CurrentUser() u: AuthUser, @Param("reference") r: string) {
    return this.billing.receipt(u, parse(reference, r));
  }

  @AnyUser()
  @Get("billing/payments/:reference/receipt.pdf")
  async receiptPdf(@CurrentUser() u: AuthUser, @Param("reference") r: string, @Res() res: Res_) {
    const f = await this.billing.receiptPdf(u, parse(reference, r));
    res.setHeader("Content-Type", f.contentType);
    res.setHeader("Content-Disposition", `attachment; filename="${f.filename}"`);
    res.setHeader("Cache-Control", "private, no-store");
    res.end(f.content);
  }

  @AnyUser()
  @RateLimited("voucher_redeem")
  @Post("billing/vouchers/redeem")
  @HttpCode(200)
  redeem(@CurrentUser() u: AuthUser, @Body() body: unknown) {
    return this.vouchers.redeem(u, parse(z.object({ code: z.string().min(8).max(40), exam: exam.optional() }), body));
  }
}

/**
 * Gateway callbacks. No login: the proof is the provider's signature over the exact request bytes.
 * Returns 401 for a bad signature, 200 once handled (including "already handled"), and lets real
 * failures surface as 5xx so the provider retries.
 */
@Controller("webhooks")
export class WebhookController {
  constructor(@Inject(BillingService) private billing: BillingService) {}

  @Public()
  @RateLimited("webhook")
  @Post(":gateway")
  @HttpCode(200)
  async hook(@Param("gateway") gateway: string, @Req() req: { rawBody?: Buffer; headers: Record<string, string | string[] | undefined>; body: unknown }) {
    if (gateway !== "paystack" && gateway !== "flutterwave") return fail(404, "unknown_gateway");
    const r = await this.billing.handleWebhook(gateway, req.rawBody, req.headers, req.body);
    if (r.status !== 200) return fail(r.status, String(r.body.error ?? "rejected"));
    return r.body;
  }
}
