import { Body, Controller, Get, HttpCode, Inject, Param, ParseUUIDPipe, Post, Query, Res } from "@nestjs/common";
import { z } from "zod";
import { Authorize, AuthUser, CurrentUser, Public, RateLimited } from "../../common/auth";
import { parse } from "../../common/errors";
import { ChallengeService } from "./challenge.service";
import { ReferralService } from "./referral.service";
import { SHARE_TARGETS, ShareService } from "./share.service";

const uuid = new ParseUUIDPipe();
const exam = z.enum(["UTME", "WASSCE", "NECO", "POST_UTME"]);
const token = z.string().trim().min(10).max(64).regex(/^[A-Za-z0-9_-]+$/);
type FileRes = { setHeader(k: string, v: string): void; end(b: Buffer): void };

/** Signed-in students: share cards, challenge links they make, and their referral code. */
@Controller()
export class SharingController {
  constructor(
    @Inject(ShareService) private shares: ShareService,
    @Inject(ChallengeService) private challenges: ChallengeService,
    @Inject(ReferralService) private referrals: ReferralService,
  ) {}

  @Authorize("practice:own")
  @Post("share-cards")
  create(@CurrentUser() u: AuthUser, @Body() body: unknown) {
    return this.shares.create(
      u,
      parse(
        z.object({
          kind: z.enum(["drill_score", "mock_improvement", "streak_milestone", "badge"]),
          // the student ticks what to show; nothing is the default
          fields: z.array(z.enum(["score", "improvement", "streak", "badge_name", "target_gap"])).max(5).default([]),
          sessionId: z.string().uuid().optional(),
          badgeCode: z.string().trim().max(40).optional(),
          withChallenge: z.boolean().optional(),
          showScoreOnChallenge: z.boolean().optional(),
        }),
        body,
      ),
    );
  }

  @Authorize("practice:own")
  @Get("share-cards/:id/image")
  async image(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string, @Query() q: unknown, @Res() res: FileRes) {
    const target = parse(z.object({ target: z.enum(SHARE_TARGETS as [string, ...string[]]).default("whatsapp_status") }), q).target as (typeof SHARE_TARGETS)[number];
    const f = await this.shares.image(u, id, target);
    res.setHeader("Content-Type", f.contentType);
    res.setHeader("Cache-Control", "private, max-age=3600");
    res.end(f.content);
  }

  @Authorize("practice:own")
  @Post("challenges")
  makeChallenge(@CurrentUser() u: AuthUser, @Body() body: unknown) {
    return this.challenges.create(
      u,
      parse(
        z.object({
          sessionId: z.string().uuid().optional(),
          exam: exam.optional(),
          subject: z.string().trim().min(2).max(30).optional(),
          count: z.number().int().min(5).max(30).optional(),
          title: z.string().trim().min(2).max(80).optional(),
          showScore: z.boolean().optional(),
        }),
        body,
      ),
    );
  }

  @Authorize("practice:own")
  @Get("me/challenges")
  myChallenges(@CurrentUser() u: AuthUser) {
    return this.challenges.mine(u);
  }

  @Authorize("practice:own")
  @Get("me/referrals")
  myReferrals(@CurrentUser() u: AuthUser) {
    return this.referrals.mine(u);
  }

  /** After signing up, a guest player claims the result they made from a challenge link. */
  @Authorize("practice:own")
  @Post("public/challenges/:token/claim")
  @HttpCode(200)
  claim(@CurrentUser() u: AuthUser, @Param("token") t: string, @Body() body: unknown) {
    const b = parse(z.object({ playId: z.string().uuid(), playToken: z.string().trim().min(10).max(80) }), body);
    return this.challenges.claim(u, parse(token, t), b.playId, b.playToken);
  }
}

/** No account needed. Rate limited by IP. These pages carry only a nickname and numbers. */
@Controller()
export class PublicSharingController {
  constructor(
    @Inject(ChallengeService) private challenges: ChallengeService,
    @Inject(ReferralService) private referrals: ReferralService,
  ) {}

  @Public()
  @RateLimited("public_challenge_play")
  @Get("public/challenges/:token")
  preview(@Param("token") t: string) {
    return this.challenges.preview(parse(token, t));
  }

  @Public()
  @RateLimited("public_challenge_play")
  @Post("public/challenges/:token/plays")
  start(@Param("token") t: string) {
    return this.challenges.startPlay(parse(token, t));
  }

  @Public()
  @RateLimited("public_challenge_play")
  @Post("public/challenges/:token/plays/:playId/submit")
  @HttpCode(200)
  submit(@Param("token") t: string, @Param("playId", uuid) playId: string, @Body() body: unknown) {
    const b = parse(
      z.object({
        playToken: z.string().trim().min(10).max(80),
        answers: z.array(z.object({ questionId: z.string().uuid(), selectedPosition: z.number().int().min(0).max(4).nullable() })).max(30),
      }),
      body,
    );
    return this.challenges.submitPlay(parse(token, t), playId, b.playToken, b.answers);
  }

  @Public()
  @RateLimited("public_challenge_play")
  @Get("r/:code")
  landing(@Param("code") code: string) {
    return this.referrals.landing(parse(z.string().trim().min(4).max(12).regex(/^[A-Za-z0-9]+$/), code));
  }
}
