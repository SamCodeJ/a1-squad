import { Body, Controller, Get, HttpCode, Inject, Param, ParseUUIDPipe, Post, Put, Query } from "@nestjs/common";
import { z } from "zod";
import { Authorize, AuthUser, CurrentUser, RateLimited } from "../../common/auth";
import { parse } from "../../common/errors";
import { GamificationService } from "../gamification/gamification.service";
import { ReferralService } from "../sharing/referral.service";
import { SessionService } from "./session.service";

const uuid = new ParseUUIDPipe();
const exam = z.enum(["UTME", "WASSCE", "NECO", "POST_UTME"]);

const answer = z.object({
  questionId: z.string().uuid(),
  selectedPosition: z.number().int().min(0).max(4).nullable(),
  clientSeq: z.number().int().min(0).max(1_000_000),
  timeSpentMs: z.number().int().min(0).max(4 * 3_600_000).optional(),
  changes: z.number().int().min(0).max(1000).optional(),
  flagged: z.boolean().optional(),
});

@Controller("sessions")
export class SessionController {
  constructor(
    @Inject(SessionService) private sessions: SessionService,
    @Inject(GamificationService) private gamification: GamificationService,
    @Inject(ReferralService) private referrals: ReferralService,
  ) {}

  @Authorize("practice:own")
  @Get("availability")
  availability(@CurrentUser() u: AuthUser, @Query("exam") examCode: string, @Query("subjects") subjects?: string) {
    return this.sessions.availability(u, parse(exam, examCode), subjects ? subjects.split(",").map((s) => s.trim()).filter(Boolean) : undefined);
  }

  @Authorize("practice:own")
  @Post()
  start(@CurrentUser() u: AuthUser, @Body() body: unknown) {
    const b = parse(
      z.object({
        kind: z.enum(["diagnostic", "full_mock", "drill"]),
        exam,
        subjects: z.array(z.string().max(30)).min(1).max(9).optional(),
        topicId: z.string().uuid().optional(),
        count: z.number().int().min(5).max(30).optional(),
      }),
      body,
    );
    // `supervised` is NOT accepted from a student: only a teacher-run class session sets it (milestone 6).
    return this.sessions.start(u, b);
  }

  @Authorize("practice:own")
  @Get()
  history(@CurrentUser() u: AuthUser) {
    return this.sessions.history(u);
  }

  @Authorize("practice:own")
  @Get(":id")
  get(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string) {
    return this.sessions.get(u, id);
  }

  @Authorize("practice:own")
  @RateLimited("answer_submit")
  @Put(":id/answers")
  save(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string, @Body() body: unknown) {
    return this.sessions.saveAnswers(u, id, parse(z.object({ answers: z.array(answer).min(1).max(200) }), body).answers);
  }

  @Authorize("practice:own")
  @Post(":id/events")
  @HttpCode(200)
  event(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string, @Body() body: unknown) {
    return this.sessions.event(u, id, parse(z.object({ type: z.enum(["pause", "resume"]) }), body).type);
  }

  @Authorize("practice:own")
  @Post(":id/submit")
  @HttpCode(200)
  async submit(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string, @Body() body: unknown) {
    const b = parse(z.object({ answers: z.array(answer).max(200).optional() }), body ?? {});
    const result = await this.sessions.submit(u, id, b.answers);
    // badges are a bonus: a failure here must never lose or hide the student's result
    let newBadges: { code: string; name: string }[] = [];
    try {
      newBadges = await this.gamification.evaluateBadges(u.id);
    } catch {
      newBadges = [];
    }
    // a friend who finishes a diagnostic may earn their inviter a reward; again, never at the cost of the result
    try {
      await this.referrals.evaluate(u.id);
    } catch {
      /* the hourly sweep will pick it up */
    }
    return { ...result, newBadges };
  }

  @Authorize("practice:own")
  @Post(":id/abandon")
  @HttpCode(200)
  abandon(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string) {
    return this.sessions.abandon(u, id);
  }

  @Authorize("practice:own")
  @Get(":id/result")
  result(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string) {
    return this.sessions.result(u, id);
  }
}
