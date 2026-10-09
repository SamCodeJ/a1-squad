import { AnalyticsService } from "../analytics/analytics.service";
import { Inject, Injectable } from "@nestjs/common";
import { SHARE_CARD_SIZES, ShareCard, ShareCardError, ShareCardKind, ShareField, ShareFacts, ShareTarget, buildShareCard } from "@a1/core";
import { DB, Db, all, one } from "../../db/db";
import { AuthUser } from "../../common/auth";
import { CLOCK, Clock } from "../../common/platform";
import { badRequest, conflict, forbidden, notFound } from "../../common/errors";
import { GamificationService } from "../gamification/gamification.service";
import { ChallengeService } from "./challenge.service";
import { renderShareCardSvg } from "./share-card-svg";

export const SHARE_TARGETS = Object.keys(SHARE_CARD_SIZES) as ShareTarget[];

interface StoredCard {
  card: ShareCard;
  challengeToken: string | null;
}

/**
 * Share cards (R1.10). A card is made only when the student taps share, holds a nickname or first name and the fields they ticked,
 * and is never posted for them. A child whose parent has not confirmed the account cannot share at all.
 */
@Injectable()
export class ShareService {
  constructor(
    @Inject(DB) private db: Db,
    @Inject(CLOCK) private clock: Clock,
    @Inject(GamificationService) private gamification: GamificationService,
    @Inject(ChallengeService) private challenges: ChallengeService,
    @Inject(AnalyticsService) private analytics: AnalyticsService,
  ) {}

  private async sessionScore(studentId: string, sessionId: string) {
    const s = await one<{ id: string; status: string; kind: string; total: string; correct: string }>(
      this.db,
      `SELECT s.id, s.status, s.kind, (SELECT count(*) FROM session_questions q WHERE q.session_id = s.id) AS total,
              (SELECT count(*) FROM attempts a WHERE a.session_id = s.id AND a.correct) AS correct
       FROM exam_sessions s WHERE s.id = $1 AND s.student_id = $2`,
      [sessionId, studentId],
    );
    if (!s) return notFound("session_not_found");
    if (s.status !== "submitted" && s.status !== "auto_submitted") return conflict("session_not_finished", "Finish it first, then share.");
    return { total: Number(s.total), correct: Number(s.correct) };
  }

  private async facts(student: AuthUser, kind: ShareCardKind, input: { sessionId?: string; badgeCode?: string }): Promise<ShareFacts> {
    if (kind === "drill_score") {
      if (!input.sessionId) return badRequest("session_required", "Choose the practice you want to share.");
      const s = await this.sessionScore(student.id, input.sessionId);
      return { score: `${s.correct}/${s.total}` };
    }
    if (kind === "mock_improvement") {
      const last = await all<{ p: string }>(
        this.db,
        "SELECT overall_percent AS p FROM session_results WHERE student_id = $1 AND kind = 'full_mock' AND eligible_for_prediction ORDER BY taken_at DESC LIMIT 2",
        [student.id],
      );
      if (last.length < 2) return conflict("nothing_to_share", "Take two full mocks to share how much you have improved.");
      const gain = Math.round((Number(last[0]!.p) - Number(last[1]!.p)) * 10) / 10;
      if (gain <= 0) return conflict("no_improvement_yet", "Your latest mock was not higher than the one before. Share when it is.");
      return { improvement: `+${gain} points since my last mock` };
    }
    if (kind === "streak_milestone") {
      const streak = await this.gamification.streak(student.id);
      if (streak.current < 3) return conflict("no_streak_yet", "Practise 3 days in a row to share a streak.");
      return { streak: streak.current };
    }
    const b = await one<{ label: string }>(
      this.db,
      `SELECT label FROM student_badges WHERE student_id = $1 ${input.badgeCode ? "AND badge_code = $2" : ""} ORDER BY earned_at DESC, id DESC LIMIT 1`,
      input.badgeCode ? [student.id, input.badgeCode] : [student.id],
    );
    if (!b) return conflict("no_badge", "You have not earned that badge yet.");
    return { badgeName: b.label };
  }

  async create(student: AuthUser, input: { kind: ShareCardKind; fields: ShareField[]; sessionId?: string; badgeCode?: string; withChallenge?: boolean; showScoreOnChallenge?: boolean }) {
    // Anyone who cannot share (a child waiting for a parent) is refused before any data is read
    if (student.status !== "active") return forbidden("Sharing is available once a parent or guardian has confirmed your account.");
    const profile = await one<{ nickname: string; real_name: string | null }>(this.db, "SELECT nickname, real_name FROM users WHERE id = $1", [student.id]);
    const first = profile?.real_name?.trim().split(/\s+/)[0] || student.nickname;
    const facts = await this.facts(student, input.kind, input);

    let challengeToken: string | null = null;
    let challengeUrl: string | undefined;
    if (input.withChallenge) {
      if (input.kind !== "drill_score" || !input.sessionId) return badRequest("challenge_needs_drill", "A challenge link can be added to a practice score.");
      const c = await this.challenges.create(student, { sessionId: input.sessionId, showScore: input.showScoreOnChallenge ?? input.fields.includes("score") });
      challengeToken = c.token;
      challengeUrl = c.url;
    }

    let card: ShareCard;
    try {
      card = buildShareCard({
        kind: input.kind,
        // a nickname is always on the card; school and full name never are
        profile: { nickname: student.nickname, firstName: first, fullName: first, schoolVisibilityOptIn: false },
        facts,
        chosenFields: input.fields,
        explicitStudentAction: true,
        allowedToShare: true,
        challengeUrl,
      });
    } catch (e) {
      if (e instanceof ShareCardError) return forbidden(e.message);
      throw e;
    }
    const stored: StoredCard = { card, challengeToken };
    const row = await one<{ id: string }>(this.db, "INSERT INTO share_cards (student_id, kind, payload, created_at) VALUES ($1,$2,$3::jsonb,$4) RETURNING id", [student.id, input.kind, JSON.stringify(stored), this.clock.now()]);
    await this.analytics.track("share_card_created", student.id, { kind: input.kind, withChallenge: !!challengeToken });
    return {
      id: row!.id,
      card,
      shareText: this.shareText(card),
      images: Object.fromEntries(SHARE_TARGETS.map((t) => [t, `/share-cards/${row!.id}/image?target=${t}`])),
    };
  }

  /** The words that go with the picture. They repeat only what is on the card. */
  private shareText(card: ShareCard): string {
    const bits: string[] = [];
    if (card.fields.score) bits.push(`I scored ${card.fields.score}`);
    if (card.fields.improvement) bits.push(String(card.fields.improvement));
    if (card.fields.streak) bits.push(`${card.fields.streak} days of practice in a row`);
    if (card.fields.badge_name) bits.push(`I earned the ${card.fields.badge_name} badge`);
    const lead = bits.length ? `${bits.join(". ")} on A1 Squad.` : "I am practising on A1 Squad.";
    return card.challengeUrl ? `${lead} Can you beat me? ${card.challengeUrl}` : lead;
  }

  async image(student: AuthUser, id: string, target: ShareTarget) {
    const r = await one<{ payload: StoredCard }>(this.db, "SELECT payload FROM share_cards WHERE id = $1 AND student_id = $2", [id, student.id]);
    if (!r) return notFound("share_card_not_found");
    return { contentType: "image/svg+xml; charset=utf-8", content: Buffer.from(renderShareCardSvg(r.payload.card, target), "utf8") };
  }
}
