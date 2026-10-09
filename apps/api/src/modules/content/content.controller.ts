import { Body, Controller, Get, HttpCode, Inject, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req } from "@nestjs/common";
import { z } from "zod";
import { Authorize, AuthUser, CurrentUser } from "../../common/auth";
import { parse } from "../../common/errors";
import { AdminConfigService } from "./admin-config.service";
import { AiDraftService } from "./ai-draft.service";
import { ContentService } from "./content.service";
import { ImportService } from "./import.service";

const exam = z.enum(["UTME", "WASSCE", "NECO", "POST_UTME"]);
const uuid = new ParseUUIDPipe();

const questionShape = z.object({
  examCodes: z.array(exam).min(1).max(4),
  subject: z.string().min(2).max(30),
  topicId: z.string().uuid(),
  difficulty: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5)]),
  source: z.discriminatedUnion("type", [z.object({ type: z.literal("original") }), z.object({ type: z.literal("past_question"), year: z.number().int().min(1978).max(2100) })]),
  stem: z.string().min(1).max(5000),
  options: z.array(z.string().min(1).max(1000)).min(4).max(5),
  correctIndex: z.number().int().min(0).max(4),
  workedSolution: z.string().max(10000).optional(),
  optionExplanations: z.array(z.string().max(3000).nullable()).max(5).optional(),
  skillTopicIds: z.array(z.string().uuid()).max(10).optional(),
  changeNote: z.string().max(300).optional(),
});

@Controller("admin")
export class ContentController {
  constructor(
    @Inject(ContentService) private content: ContentService,
    @Inject(ImportService) private imports: ImportService,
    @Inject(AiDraftService) private ai: AiDraftService,
    @Inject(AdminConfigService) private config: AdminConfigService,
  ) {}

  // ---- questions
  @Authorize("content:question:write")
  @Post("questions")
  create(@CurrentUser() u: AuthUser, @Body() body: unknown) {
    return this.content.create(u, parse(questionShape, body));
  }

  @Authorize("content:question:review")
  @Get("questions")
  list(@CurrentUser() u: AuthUser, @Query() q: Record<string, string>) {
    const f = parse(
      z.object({ status: z.enum(["draft", "in_review", "approved", "retired"]).optional(), subject: z.string().max(30).optional(), topicId: z.string().uuid().optional(), q: z.string().max(100).optional(), limit: z.coerce.number().int().min(1).max(200).optional(), offset: z.coerce.number().int().min(0).optional() }),
      q,
    );
    return this.content.list(u, f);
  }

  @Authorize("content:question:review")
  @Get("questions/:id")
  get(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string) {
    return this.content.get(u, id);
  }

  @Authorize("content:question:write")
  @Put("questions/:id")
  update(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string, @Body() body: unknown) {
    return this.content.update(u, id, parse(questionShape.partial(), body));
  }

  @Authorize("content:question:write")
  @Post("questions/:id/submit")
  @HttpCode(200)
  submit(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string) {
    return this.content.submitForReview(u, id);
  }

  @Authorize("content:question:review")
  @Post("questions/:id/send-back")
  @HttpCode(200)
  sendBack(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string, @Body() body: unknown) {
    return this.content.sendBack(u, id, parse(z.object({ note: z.string().min(3).max(500) }), body).note);
  }

  @Authorize("content:question:approve")
  @Post("questions/:id/approve")
  @HttpCode(200)
  approve(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string, @Req() req: { ip?: string }) {
    return this.content.approve(u, id, req.ip);
  }

  @Authorize("content:question:retire")
  @Post("questions/:id/retire")
  @HttpCode(200)
  retire(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string, @Body() body: unknown, @Req() req: { ip?: string }) {
    return this.content.retire(u, id, parse(z.object({ reason: z.string().min(3).max(300) }), body).reason, req.ip);
  }

  // ---- AI drafting (assistant only; output is pending review)
  @Authorize("content:question:write")
  @Post("questions/:id/ai-draft")
  aiDraft(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string) {
    return this.ai.request(u, id);
  }

  @Authorize("content:question:write")
  @Get("questions/:id/ai-drafts")
  aiDrafts(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string) {
    return this.ai.list(u, id);
  }

  @Authorize("content:question:write")
  @Post("ai-drafts/:id/decision")
  @HttpCode(200)
  aiDecision(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string, @Body() body: unknown) {
    return this.ai.decide(u, id, parse(z.object({ accept: z.boolean() }), body).accept);
  }

  // ---- bulk import (formats A, B, CSV)
  @Authorize("content:question:write")
  @Post("imports/preview")
  @HttpCode(200)
  preview(@CurrentUser() u: AuthUser, @Body() body: unknown) {
    return this.imports.preview(u, parse(z.object({ format: z.enum(["auto", "readefined_a", "readefined_b", "csv"]).default("auto"), content: z.string().min(1), defaultExams: z.array(exam).min(1).max(4) }), body));
  }

  @Authorize("content:question:write")
  @Post("imports/:id/commit")
  @HttpCode(200)
  commit(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string) {
    return this.imports.commit(u, id);
  }

  @Authorize("content:question:write")
  @Post("imports/:id/discard")
  @HttpCode(200)
  discard(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string) {
    return this.imports.discard(u, id);
  }

  // ---- topic map
  @Authorize("content:question:write")
  @Get("syllabus/:exam/topics")
  topics(@CurrentUser() u: AuthUser, @Param("exam") examCode: string) {
    return this.config.listTopics(u, parse(exam, examCode));
  }

  @Authorize("content:syllabus:write")
  @Post("syllabus/:exam/topics")
  createTopic(@CurrentUser() u: AuthUser, @Param("exam") examCode: string, @Body() body: unknown, @Req() req: { ip?: string }) {
    const b = parse(z.object({ subject: z.string().max(30), code: z.string().min(2).max(60), name: z.string().min(2).max(120), parentId: z.string().uuid().nullable().optional(), weight: z.number().min(0).max(100).nullable().optional(), sortOrder: z.number().int().optional() }), body);
    return this.config.createTopic(u, parse(exam, examCode), b, req.ip);
  }

  @Authorize("content:syllabus:write")
  @Patch("topics/:id")
  updateTopic(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string, @Body() body: unknown, @Req() req: { ip?: string }) {
    const b = parse(z.object({ name: z.string().min(2).max(120).optional(), weight: z.number().min(0).max(100).nullable().optional(), sortOrder: z.number().int().optional(), parentId: z.string().uuid().nullable().optional() }), body);
    return this.config.updateTopic(u, id, b, req.ip);
  }

  @Authorize("content:syllabus:write")
  @Put("topics/:id/prerequisites")
  prerequisites(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string, @Body() body: unknown, @Req() req: { ip?: string }) {
    return this.config.setPrerequisites(u, id, parse(z.object({ prerequisiteIds: z.array(z.string().uuid()).max(20) }), body).prerequisiteIds, req.ip);
  }

  // ---- exam configuration
  @Authorize("admin:exams:configure")
  @Get("exam-editions")
  editions(@CurrentUser() u: AuthUser) {
    return this.config.listEditions(u);
  }

  @Authorize("admin:exams:configure")
  @Put("exam-editions/:id/config")
  updateConfig(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string, @Body() body: unknown, @Req() req: { ip?: string }) {
    return this.config.updateConfig(u, id, parse(z.record(z.string(), z.unknown()), body) as never, req.ip);
  }

  @Authorize("admin:exams:configure")
  @Post("exam-editions/:id/resolve-confirm")
  @HttpCode(200)
  resolve(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string, @Body() body: unknown, @Req() req: { ip?: string }) {
    const b = parse(z.object({ item: z.string().min(3), evidence: z.string().min(5).max(500) }), body);
    return this.config.resolveConfirmItem(u, id, b.item, b.evidence, req.ip);
  }

  @Authorize("admin:exams:configure")
  @Post("exam-editions/:id/status")
  @HttpCode(200)
  status(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string, @Body() body: unknown, @Req() req: { ip?: string }) {
    const b = parse(z.object({ status: z.enum(["draft", "confirmed", "live"]), active: z.boolean().optional() }), body);
    return this.config.setStatus(u, id, b.status, b.active, req.ip);
  }
}
