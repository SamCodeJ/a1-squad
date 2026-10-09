import { Body, Controller, Delete, Get, HttpCode, Inject, Param, ParseUUIDPipe, Post, Put, Query, Req, Res } from "@nestjs/common";
import { z } from "zod";
import { Authorize, AuthUser, CurrentUser, RateLimited } from "../../common/auth";
import { parse } from "../../common/errors";
import { ResultService } from "./result.service";

const uuid = new ParseUUIDPipe();
const exam = z.enum(["UTME", "WASSCE", "NECO", "POST_UTME"]);
const subjectResult = z.object({
  subject: z.string().trim().min(2).max(40),
  score: z.number().int().min(0).max(100).nullable().optional(),
  grade: z.string().trim().regex(/^[A-Fa-f][1-9]$/).nullable().optional(),
});
type FileRes = { setHeader(k: string, v: string): void; end(b: Buffer): void };

/** Sending the result you really got, and agreeing to us keeping it. */
@Controller()
export class ResultController {
  constructor(@Inject(ResultService) private results: ResultService) {}

  @Authorize("practice:own")
  @Get("me/real-results")
  status(@CurrentUser() u: AuthUser) {
    return this.results.status(u);
  }

  @Authorize("practice:own")
  @RateLimited("result_submit")
  @Post("me/real-results")
  submit(@CurrentUser() u: AuthUser, @Body() body: unknown) {
    const b = parse(
      z.object({
        exam,
        overallScore: z.number().int().min(0).max(400).nullable().optional(),
        subjects: z.array(subjectResult).max(12).optional(),
        consentConfirmed: z.boolean(),
        slip: z.object({ contentType: z.enum(["image/jpeg", "image/png", "image/webp", "application/pdf"]), dataBase64: z.string().min(100).max(4_200_000) }),
      }),
      body,
    );
    return this.results.submit(u, b);
  }

  @Authorize("practice:own")
  @Put("me/results-consent")
  grant(@CurrentUser() u: AuthUser) {
    return this.results.grantConsent(u);
  }

  @Authorize("practice:own")
  @Delete("me/results-consent")
  withdraw(@CurrentUser() u: AuthUser) {
    return this.results.withdrawConsent(u);
  }

  // ---- a parent agrees for a child

  @Authorize("consent:manage_child")
  @Post("parent/children/:studentId/results-consent")
  @HttpCode(200)
  parentGrant(@CurrentUser() u: AuthUser, @Param("studentId", uuid) studentId: string) {
    return this.results.parentGrant(u, studentId);
  }

  @Authorize("consent:manage_child")
  @Post("parent/children/:studentId/results-consent/withdraw")
  @HttpCode(200)
  parentWithdraw(@CurrentUser() u: AuthUser, @Param("studentId", uuid) studentId: string) {
    return this.results.parentWithdraw(u, studentId);
  }

  // ---- staff: the verification queue

  @Authorize("admin:moderation:act")
  @Get("admin/real-results")
  queue(@CurrentUser() u: AuthUser, @Query() q: unknown) {
    return this.results.queue(u, parse(z.object({ status: z.enum(["pending", "verified", "rejected"]).default("pending"), limit: z.coerce.number().int().min(1).max(100).default(50), offset: z.coerce.number().int().min(0).default(0) }), q));
  }

  @Authorize("admin:moderation:act")
  @Get("admin/real-results/:id/slip")
  async slip(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string, @Req() req: { ip?: string }, @Res() res: FileRes) {
    const f = await this.results.slip(u, id, req.ip);
    res.setHeader("Content-Type", f.contentType);
    res.setHeader("Content-Disposition", "inline");
    res.end(f.content);
  }

  @Authorize("admin:moderation:act")
  @Post("admin/real-results/:id/decision")
  @HttpCode(200)
  decide(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string, @Body() body: unknown, @Req() req: { ip?: string }) {
    const b = parse(
      z.object({
        decision: z.enum(["verify", "reject"]),
        note: z.string().trim().max(300).optional(),
        overallScore: z.number().int().min(0).max(400).nullable().optional(),
        subjects: z.array(subjectResult).max(12).optional(),
      }),
      body,
    );
    return this.results.decide(u, id, b, req.ip);
  }

  @Authorize("admin:kpi:read")
  @Get("admin/real-results-accuracy")
  accuracy(@CurrentUser() u: AuthUser, @Query() q: unknown) {
    return this.results.accuracy(u, parse(z.object({ exam: exam.optional() }), q).exam);
  }
}
