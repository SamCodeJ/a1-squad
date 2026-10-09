import { Body, Controller, Get, HttpCode, Inject, Param, ParseIntPipe, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import { z } from "zod";
import { Authorize, AuthUser, CurrentUser, RateLimited } from "../../common/auth";
import { parse } from "../../common/errors";
import { PracticeService, REPORT_CATEGORIES } from "./practice.service";

const uuid = new ParseUUIDPipe();
const exam = z.enum(["UTME", "WASSCE", "NECO", "POST_UTME"]);

@Controller()
export class PracticeController {
  constructor(@Inject(PracticeService) private practice: PracticeService) {}

  // ---- daily plan
  @Authorize("practice:own")
  @Get("practice/plan")
  plan(@CurrentUser() u: AuthUser, @Query("exam") e: string) {
    return this.practice.plan(u, parse(exam, e));
  }

  @Authorize("practice:own")
  @Post("practice/plan/items/:index/start")
  start(@CurrentUser() u: AuthUser, @Param("index", ParseIntPipe) index: number, @Body() body: unknown) {
    return this.practice.startPlanItem(u, parse(z.object({ exam }), body).exam, index);
  }

  // ---- revenge rounds
  @Authorize("practice:own")
  @Get("practice/revenge")
  revenge(@CurrentUser() u: AuthUser, @Query("exam") e: string) {
    return this.practice.revenge(u, parse(exam, e));
  }

  @Authorize("practice:own")
  @Post("practice/revenge/start")
  startRevenge(@CurrentUser() u: AuthUser, @Body() body: unknown) {
    const b = parse(z.object({ exam, count: z.number().int().min(1).max(30).optional() }), body);
    return this.practice.startRevenge(u, b.exam, b.count);
  }

  // ---- mistake bank
  @Authorize("practice:own")
  @Get("practice/mistakes")
  mistakes(@CurrentUser() u: AuthUser, @Query() q: Record<string, string>) {
    return this.practice.mistakes(
      u,
      parse(z.object({ subject: z.string().max(30).optional(), topicId: z.string().uuid().optional(), status: z.enum(["open", "mastered", "all"]).optional(), limit: z.coerce.number().int().min(1).max(50).optional(), offset: z.coerce.number().int().min(0).optional() }), q),
    );
  }

  @Authorize("practice:own")
  @Post("practice/mistakes/start")
  startMistakes(@CurrentUser() u: AuthUser, @Body() body: unknown) {
    const b = parse(z.object({ exam, subject: z.string().max(30).optional(), topicId: z.string().uuid().optional(), count: z.number().int().min(1).max(30).optional() }), body);
    return this.practice.startMistakeRound(u, b.exam, b);
  }

  // ---- report an error
  @Authorize("practice:own")
  @RateLimited("report_content")
  @Post("questions/:id/report")
  @HttpCode(201)
  report(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string, @Body() body: unknown) {
    return this.practice.reportQuestion(u, id, parse(z.object({ category: z.enum(REPORT_CATEGORIES), detail: z.string().max(1000).optional() }), body));
  }

  // ---- admin review queue
  @Authorize("content:question:review")
  @Get("admin/question-reports")
  reports(@CurrentUser() u: AuthUser, @Query() q: Record<string, string>) {
    return this.practice.listReports(u, parse(z.object({ status: z.enum(["open", "fixed", "dismissed"]).optional(), limit: z.coerce.number().int().min(1).max(200).optional(), offset: z.coerce.number().int().min(0).optional() }), q));
  }

  @Authorize("content:question:review")
  @Patch("admin/question-reports/:id")
  resolve(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string, @Body() body: unknown) {
    const b = parse(z.object({ status: z.enum(["fixed", "dismissed"]), note: z.string().max(500).optional() }), body);
    return this.practice.resolveReport(u, id, b.status, b.note);
  }
}
