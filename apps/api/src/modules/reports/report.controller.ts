import { Body, Controller, Delete, Get, HttpCode, Inject, Param, ParseUUIDPipe, Post, Put, Query, Req, Res } from "@nestjs/common";
import { z } from "zod";
import { Authorize, AnyUser, AuthUser, CurrentUser, RateLimited } from "../../common/auth";
import { parse } from "../../common/errors";
import { ReportService } from "./report.service";
import { TargetService } from "./target.service";

const uuid = new ParseUUIDPipe();
const exam = z.enum(["UTME", "WASSCE", "NECO", "POST_UTME"]);

@Controller()
export class ReportController {
  constructor(@Inject(ReportService) private reports: ReportService, @Inject(TargetService) private targets: TargetService) {}

  // ---- reports
  @Authorize("results:read_own")
  @Get("reports/result/:sessionId")
  result(@CurrentUser() u: AuthUser, @Param("sessionId", uuid) id: string) {
    return this.reports.resultReport(u, id);
  }

  @Authorize("results:read_own")
  @Get("reports/prediction")
  prediction(@CurrentUser() u: AuthUser, @Query("exam") e: string) {
    return this.reports.prediction(u, parse(exam, e));
  }

  @Authorize("results:read_own")
  @Get("reports/prediction/history")
  history(@CurrentUser() u: AuthUser, @Query("exam") e: string) {
    return this.reports.predictionHistory(u, parse(exam, e));
  }

  @Authorize("results:read_own")
  @Get("reports/readiness")
  readiness(@CurrentUser() u: AuthUser, @Query("exam") e: string) {
    return this.reports.readinessReport(u, parse(exam, e));
  }

  @Authorize("results:read_own")
  @RateLimited("report_pdf")
  @Post("reports/readiness/pdf")
  @HttpCode(202)
  pdf(@CurrentUser() u: AuthUser, @Body() body: unknown) {
    return this.reports.createReadinessPdf(u, parse(z.object({ exam }), body).exam);
  }

  @Authorize("results:read_own")
  @Get("reports/jobs/:id")
  job(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string) {
    return this.reports.job(u, id);
  }

  @Authorize("results:read_own")
  @Get("reports/jobs/:id/file")
  async file(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string, @Res() res: { setHeader(k: string, v: string): void; end(b: Buffer): void }) {
    const f = await this.reports.jobFile(u, id);
    res.setHeader("Content-Type", f.contentType);
    res.setHeader("Content-Disposition", `attachment; filename="${f.filename}"`);
    res.setHeader("Cache-Control", "private, no-store");
    res.end(f.content);
  }

  // ---- targets and cut-offs
  @Authorize("practice:own")
  @Get("cutoffs")
  cutoffs(@CurrentUser() _u: AuthUser, @Query() q: Record<string, string>) {
    const f = parse(z.object({ exam, query: z.string().max(100).optional(), limit: z.coerce.number().int().min(1).max(50).optional() }), q);
    return this.targets.search(f.exam, f.query, f.limit);
  }

  @Authorize("practice:own")
  @Get("me/target")
  getTarget(@CurrentUser() u: AuthUser, @Query("exam") e: string) {
    return this.targets.get(u.id, parse(exam, e)).then((t) => t ?? { exam: e, score: null });
  }

  @Authorize("practice:own")
  @Put("me/target")
  setTarget(@CurrentUser() u: AuthUser, @Body() body: unknown) {
    const b = parse(z.object({ exam, cutoffId: z.string().uuid().optional(), score: z.number().int().min(0).max(1000).optional() }), body);
    return this.targets.set(u, b);
  }

  @Authorize("practice:own")
  @Delete("me/target")
  clearTarget(@CurrentUser() u: AuthUser, @Query("exam") e: string) {
    return this.targets.clear(u, parse(exam, e));
  }

  // ---- admin CMS: cut-off editor
  @Authorize("admin:exams:configure")
  @Get("admin/institutions")
  institutions(@CurrentUser() u: AuthUser) {
    return this.targets.listInstitutions(u);
  }

  @Authorize("admin:exams:configure")
  @Get("admin/courses")
  courses(@CurrentUser() u: AuthUser) {
    return this.targets.listCourses(u);
  }

  @Authorize("admin:exams:configure")
  @Get("admin/cutoffs")
  adminCutoffs(@CurrentUser() u: AuthUser, @Query() q: Record<string, string>) {
    return this.targets.listAll(u, parse(z.object({ exam: exam.optional(), q: z.string().max(100).optional(), limit: z.coerce.number().int().min(1).max(200).optional(), offset: z.coerce.number().int().min(0).optional() }), q));
  }

  @Authorize("admin:exams:configure")
  @Put("admin/cutoffs")
  saveCutoff(@CurrentUser() u: AuthUser, @Body() body: unknown, @Req() req: { ip?: string }) {
    const b = parse(z.object({ institutionId: z.string().uuid(), courseId: z.string().uuid(), exam, year: z.number().int().min(2000).max(2100), minScore: z.number().min(0).max(1000), source: z.string().min(3).max(300) }), body);
    return this.targets.saveCutoff(u, b, req.ip);
  }

  @Authorize("admin:exams:configure")
  @Delete("admin/cutoffs/:id")
  deleteCutoff(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string, @Req() req: { ip?: string }) {
    return this.targets.deleteCutoff(u, id, req.ip);
  }

  @Authorize("admin:exams:configure")
  @Post("admin/institutions")
  saveInstitution(@CurrentUser() u: AuthUser, @Body() body: unknown, @Req() req: { ip?: string }) {
    const b = parse(z.object({ id: z.string().uuid().optional(), name: z.string().min(2).max(200), shortName: z.string().max(30).optional(), kind: z.enum(["university", "polytechnic", "college_of_education", "other"]).optional(), state: z.string().max(40).optional(), active: z.boolean().optional() }), body);
    return this.targets.saveInstitution(u, b, req.ip);
  }

  @Authorize("admin:exams:configure")
  @Post("admin/courses")
  saveCourse(@CurrentUser() u: AuthUser, @Body() body: unknown, @Req() req: { ip?: string }) {
    const b = parse(z.object({ id: z.string().uuid().optional(), name: z.string().min(2).max(200), active: z.boolean().optional() }), body);
    return this.targets.saveCourse(u, b, req.ip);
  }
}
