import { Body, Controller, Delete, Get, HttpCode, Inject, Param, ParseUUIDPipe, Post, Put, Query, Req } from "@nestjs/common";
import { z } from "zod";
import { LEADERBOARD_MEASURES, LEADERBOARD_PERIODS } from "@a1/core";
import { AnyUser, Authorize, AuthUser, CurrentUser, RateLimited } from "../../common/auth";
import { parse } from "../../common/errors";
import { GamificationService } from "./gamification.service";
import { GroupService, ScopeType } from "./group.service";
import { QotdService } from "./qotd.service";

const uuid = new ParseUUIDPipe();
const exam = z.enum(["UTME", "WASSCE", "NECO", "POST_UTME"]);
const measure = z.enum(LEADERBOARD_MEASURES);
const period = z.enum(LEADERBOARD_PERIODS);
const scopeType = z.enum(["class", "friends"]);
const ip = (req: { ip?: string }) => req.ip;
const scope = (t: string): ScopeType => parse(scopeType, t);
const boardQuery = z.object({ measure: measure.default("improved"), period: period.default("week") });

/** What students see for effort: XP, rank, streak, badges, the home screen, the question of the day and hints. */
@Controller()
export class GamificationController {
  constructor(
    @Inject(GamificationService) private g: GamificationService,
    @Inject(QotdService) private qotd: QotdService,
  ) {}

  @Authorize("practice:own")
  @Get("me/home")
  home(@CurrentUser() u: AuthUser, @Query() q: unknown) {
    return this.g.home(u, parse(z.object({ exam: exam.optional() }), q).exam);
  }

  @Authorize("practice:own")
  @Get("me/xp")
  xp(@CurrentUser() u: AuthUser) {
    return this.g.xpSummary(u.id);
  }

  @Authorize("practice:own")
  @Get("me/streak")
  streak(@CurrentUser() u: AuthUser) {
    return this.g.streak(u.id);
  }

  @Authorize("practice:own")
  @Get("me/badges")
  badges(@CurrentUser() u: AuthUser) {
    return this.g.badges(u.id);
  }

  @Authorize("practice:own")
  @Get("me/qotd")
  today(@CurrentUser() u: AuthUser, @Query() q: unknown) {
    return this.qotd.get(u, parse(z.object({ exam }), q).exam);
  }

  @Authorize("practice:own")
  @Post("me/qotd/answer")
  @HttpCode(200)
  answerToday(@CurrentUser() u: AuthUser, @Body() body: unknown) {
    const b = parse(z.object({ exam, selectedPosition: z.number().int().min(0).max(9) }), body);
    return this.qotd.answer(u, b.exam, b.selectedPosition);
  }

  @Authorize("practice:own")
  @Get("me/leaderboard-visibility")
  visibility(@CurrentUser() u: AuthUser) {
    return this.g.getLeaderboardVisibility(u);
  }

  @Authorize("practice:own")
  @Put("me/leaderboard-visibility")
  setVisibility(@CurrentUser() u: AuthUser, @Body() body: unknown) {
    return this.g.setLeaderboardVisibility(u, parse(z.object({ showOnLeaderboards: z.boolean() }), body).showOnLeaderboards);
  }

  @Authorize("practice:own")
  @Post("sessions/:id/hint")
  @HttpCode(200)
  hint(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string, @Body() body: unknown) {
    return this.g.hint(u, id, parse(z.object({ questionId: z.string().uuid() }), body).questionId);
  }

  // ---- ranks (read by every signed-in user; changed by an admin) and exam dates

  @AnyUser()
  @Get("ranks")
  ranks() {
    return this.g.tiers().then((tiers) => ({ tiers }));
  }

  @Authorize("admin:plans:write")
  @Put("admin/ranks")
  setRanks(@CurrentUser() u: AuthUser, @Body() body: unknown, @Req() req: { ip?: string }) {
    const b = parse(z.object({ tiers: z.array(z.object({ name: z.string().trim().min(2).max(30), atXp: z.number().int().min(0) })).min(2).max(20) }), body);
    return this.g.setTiers(u, b.tiers, ip(req));
  }

  @Authorize("admin:exams:configure")
  @Put("admin/exam-date")
  examDate(@CurrentUser() u: AuthUser, @Body() body: unknown, @Req() req: { ip?: string }) {
    const b = parse(z.object({ exam, date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(), note: z.string().trim().max(200).optional(), resultsReleasedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional() }), body);
    return this.g.setExamDate(u, b.exam, b.date, b.note, ip(req), b.resultsReleasedOn);
  }
}

/** Friend groups, class and group boards, goals and group challenges. */
@Controller()
export class GroupController {
  constructor(@Inject(GroupService) private groups: GroupService) {}

  @Authorize("practice:own")
  @Get("me/groups")
  mine(@CurrentUser() u: AuthUser) {
    return this.groups.mine(u);
  }

  @Authorize("group:create_invite_only")
  @Post("groups")
  create(@CurrentUser() u: AuthUser, @Body() body: unknown) {
    return this.groups.create(u, parse(z.object({ name: z.string().trim().min(2).max(40), exam, maxSize: z.number().int().min(2).max(500).optional() }), body));
  }

  @Authorize("group:join")
  @RateLimited("class_code")
  @Post("groups/join")
  @HttpCode(200)
  join(@CurrentUser() u: AuthUser, @Body() body: unknown) {
    return this.groups.join(u, parse(z.object({ code: z.string().trim().min(6).max(12) }), body).code);
  }

  @Authorize("practice:own")
  @Post("groups/:id/invite")
  @HttpCode(200)
  invite(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string) {
    return this.groups.invite(u, id);
  }

  @Authorize("practice:own")
  @Post("groups/:id/leave")
  @HttpCode(200)
  leave(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string) {
    return this.groups.leave(u, id);
  }

  @Authorize("practice:own")
  @Put("groups/:id")
  rename(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string, @Body() body: unknown) {
    return this.groups.rename(u, id, parse(z.object({ name: z.string().trim().min(2).max(40) }), body).name);
  }

  @Authorize("practice:own")
  @Delete("groups/:id/members/:memberId")
  remove(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string, @Param("memberId", uuid) memberId: string) {
    return this.groups.removeMember(u, id, memberId);
  }

  // ---- anything below works for a class ("class") or a friend group ("friends"); who may look is decided by the service

  @AnyUser()
  @Get("groups/:type/:id/members")
  members(@CurrentUser() u: AuthUser, @Param("type") t: string, @Param("id", uuid) id: string) {
    return this.groups.members(u, scope(t), id);
  }

  @AnyUser()
  @Put("groups/:type/:id/boards")
  setBoards(@CurrentUser() u: AuthUser, @Param("type") t: string, @Param("id", uuid) id: string, @Body() body: unknown) {
    return this.groups.setBoards(u, scope(t), id, parse(z.object({ boards: z.array(measure).min(1).max(3) }), body).boards);
  }

  @AnyUser()
  @Get("groups/:type/:id/leaderboard")
  leaderboard(@CurrentUser() u: AuthUser, @Param("type") t: string, @Param("id", uuid) id: string, @Query() q: unknown) {
    const b = parse(boardQuery, q);
    return this.groups.leaderboard(u, scope(t), id, b.measure, b.period);
  }

  @AnyUser()
  @Post("groups/:type/:id/goals")
  createGoal(@CurrentUser() u: AuthUser, @Param("type") t: string, @Param("id", uuid) id: string, @Body() body: unknown) {
    const b = parse(
      z.object({
        title: z.string().trim().min(2).max(80),
        targetQuestions: z.number().int().min(10).max(100000),
        startsOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        endsOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      }),
      body,
    );
    return this.groups.createGoal(u, scope(t), id, b);
  }

  @AnyUser()
  @Get("groups/:type/:id/goals")
  goals(@CurrentUser() u: AuthUser, @Param("type") t: string, @Param("id", uuid) id: string) {
    return this.groups.goals(u, scope(t), id);
  }

  @AnyUser()
  @Post("groups/:type/:id/goals/:goalId/cancel")
  @HttpCode(200)
  cancelGoal(@CurrentUser() u: AuthUser, @Param("type") t: string, @Param("id", uuid) id: string, @Param("goalId", uuid) goalId: string) {
    return this.groups.cancelGoal(u, scope(t), id, goalId);
  }

  // ---- friend challenges

  @Authorize("practice:own")
  @Post("groups/friends/:id/challenges")
  createChallenge(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string, @Body() body: unknown) {
    const b = parse(
      z.object({
        title: z.string().trim().min(2).max(80),
        subject: z.string().trim().min(2).max(30),
        topicId: z.string().uuid().optional(),
        count: z.number().int().min(5).max(30).default(10),
        dueAt: z.coerce.date(),
      }),
      body,
    );
    return this.groups.createChallenge(u, id, b);
  }

  @Authorize("practice:own")
  @Get("groups/friends/:id/challenges")
  challenges(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string) {
    return this.groups.challenges(u, id);
  }

  @Authorize("practice:own")
  @Post("groups/friends/:id/challenges/:challengeId/cancel")
  @HttpCode(200)
  cancelChallenge(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string, @Param("challengeId", uuid) cid: string) {
    return this.groups.cancelChallenge(u, id, cid);
  }

  @Authorize("practice:own")
  @Get("groups/friends/:id/challenges/:challengeId/board")
  challengeBoard(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string, @Param("challengeId", uuid) cid: string) {
    return this.groups.challengeBoard(u, id, cid);
  }

  @Authorize("practice:own")
  @Post("me/challenges/:challengeId/start")
  @HttpCode(200)
  startChallenge(@CurrentUser() u: AuthUser, @Param("challengeId", uuid) cid: string) {
    return this.groups.startChallenge(u, cid);
  }

  @AnyUser()
  @Get("groups/class/:id/assignments/:assignmentId/board")
  classChallengeBoard(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string, @Param("assignmentId", uuid) aid: string) {
    return this.groups.classChallengeBoard(u, id, aid);
  }

  // ---- national and school boards

  @Authorize("practice:own")
  @Get("leaderboards/national")
  national(@CurrentUser() u: AuthUser, @Query() q: unknown) {
    const b = parse(boardQuery.extend({ exam }), q);
    return this.groups.nationalBoard(u, b.measure, b.period, b.exam);
  }

  @AnyUser()
  @Get("leaderboards/school")
  school(@CurrentUser() u: AuthUser, @Query() q: unknown) {
    const b = parse(boardQuery.extend({ exam, schoolId: z.string().uuid().optional() }), q);
    return this.groups.schoolBoard(u, b.measure, b.period, b.exam, b.schoolId);
  }
}
