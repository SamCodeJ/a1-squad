import { AnalyticsService } from "../analytics/analytics.service";
import { Inject, Injectable } from "@nestjs/common";
import { ExamId, optionOrder, questionOrder, shortExplanation } from "@a1/core";
import { createHash, randomBytes } from "node:crypto";
import { DB, Db, all, one } from "../../db/db";
import { AuthUser } from "../../common/auth";
import { AppConfig, CLOCK, CONFIG, Clock } from "../../common/platform";
import { badRequest, conflict, fail, forbidden, notFound } from "../../common/errors";
import { pickQuestionSet } from "../classes/question-set";
import { ExamCatalog } from "../exams/exam-catalog.service";

const DAY = 86_400_000;
const HOUR = 3_600_000;
const MAX_CHALLENGES_PER_DAY = 20;
const MAX_PLAYS_PER_CHALLENGE = 2000;
/** A play must be handed in within this long of starting it. */
const PLAY_WINDOW_MS = 2 * HOUR;
const SECONDS_PER_QUESTION = 90;

const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const newToken = (bytes: number) => randomBytes(bytes).toString("base64url");

interface ChallengeRow {
  id: string;
  creator_id: string;
  exam_code: ExamId;
  subject: string;
  title: string;
  question_version_ids: string[];
  token: string;
  creator_correct: number | null;
  creator_total: number | null;
  show_score: boolean;
  expires_at: Date;
  creator_nickname: string;
  creator_status: string;
  referral_code: string | null;
}

const SELECT_CHALLENGE = `SELECT c.id, c.creator_id, e.code AS exam_code, c.subject, c.title, c.question_version_ids, c.token, c.creator_correct, c.creator_total, c.show_score, c.expires_at,
                                 u.nickname AS creator_nickname, u.status AS creator_status, p.referral_code
                          FROM challenges c JOIN exams e ON e.id = c.exam_id JOIN users u ON u.id = c.creator_id
                          LEFT JOIN student_profiles p ON p.user_id = c.creator_id`;

/**
 * Challenge links (R1.10): a fixed set of questions anyone can play from a link, with no account. The challenger's name is their nickname;
 * their score is shown only if they chose to show it. An anonymous play keeps no personal data; signing up lets the player claim it.
 */
@Injectable()
export class ChallengeService {
  constructor(
    @Inject(DB) private db: Db,
    @Inject(CLOCK) private clock: Clock,
    @Inject(CONFIG) private cfg: AppConfig,
    @Inject(ExamCatalog) private catalog: ExamCatalog,
    @Inject(AnalyticsService) private analytics: AnalyticsService,
  ) {}

  url(token: string) {
    return `${this.cfg.PUBLIC_WEB_URL.replace(/\/$/, "")}/c/${token}`;
  }

  // ------------------------------------------------------------ making a challenge (signed in)

  /** From a finished practice drill (so the challenger's own score is on the board), or from a fresh random set. */
  async create(student: AuthUser, input: { sessionId?: string; exam?: ExamId; subject?: string; count?: number; title?: string; showScore?: boolean }) {
    if (student.status !== "active") return forbidden("Ask a parent or guardian to confirm your account first.");
    const now = this.clock.now();
    const recent = await one<{ n: string }>(this.db, "SELECT count(*)::text AS n FROM challenges WHERE creator_id = $1 AND created_at >= $2", [student.id, new Date(now.getTime() - DAY)]);
    if (Number(recent!.n) >= MAX_CHALLENGES_PER_DAY) return fail(429, "too_many_challenges", "You have made a lot of challenges today. Try again tomorrow.");

    let examId: string;
    let subject: string;
    let versions: string[];
    let correct: number | null = null;
    let total: number | null = null;
    let sessionId: string | null = null;

    if (input.sessionId) {
      const s = await one<{ id: string; kind: string; status: string; exam_id: string; subjects: string[]; question_count: number }>(
        this.db,
        "SELECT s.id, s.kind, s.status, ed.exam_id, s.subjects, s.question_count FROM exam_sessions s JOIN exam_editions ed ON ed.id = s.exam_edition_id WHERE s.id = $1 AND s.student_id = $2",
        [input.sessionId, student.id],
      );
      if (!s) return notFound("session_not_found");
      if (s.kind !== "drill") return badRequest("drill_only", "A challenge is made from a practice drill.");
      if (s.status !== "submitted" && s.status !== "auto_submitted") return conflict("session_not_finished", "Finish the practice first, then challenge your friends.");
      const qs = await all<{ question_version_id: string }>(this.db, "SELECT question_version_id FROM session_questions WHERE session_id = $1 ORDER BY position", [s.id]);
      if (qs.length < 5 || qs.length > 30) return badRequest("size_invalid", "A challenge has between 5 and 30 questions.");
      versions = qs.map((q) => q.question_version_id);
      examId = s.exam_id;
      subject = s.subjects.length === 1 ? s.subjects[0]! : "mixed";
      total = qs.length;
      correct = Number((await one<{ n: string }>(this.db, "SELECT count(*)::text AS n FROM attempts WHERE session_id = $1 AND correct", [s.id]))!.n);
      sessionId = s.id;
    } else {
      if (!input.exam || !input.subject) return badRequest("source_required", "Say which practice to challenge from, or choose an exam and subject.");
      const edition = await this.catalog.getActive(input.exam);
      const count = input.count ?? 10;
      if (count < 5 || count > 30) return badRequest("size_invalid", "A challenge has between 5 and 30 questions.");
      const subjectRow = await one<{ code: string }>(this.db, "SELECT code FROM subjects WHERE code = $1", [input.subject]);
      if (!subjectRow) return badRequest("subject_invalid", `${input.subject} is not a subject.`);
      const ids = await pickQuestionSet(this.db, { examId: edition.examId, subject: input.subject, count });
      versions = (
        await all<{ id: string }>(this.db, "SELECT DISTINCT ON (question_id) id FROM question_versions WHERE question_id = ANY($1::uuid[]) AND status = 'approved' ORDER BY question_id, version DESC", [ids])
      ).map((r) => r.id);
      examId = edition.examId;
      subject = input.subject;
    }

    const exam = (await one<{ code: ExamId }>(this.db, "SELECT code FROM exams WHERE id = $1", [examId]))!.code;
    const token = newToken(18);
    const title = (input.title?.trim() || `${subject === "mixed" ? "Mixed" : subject[0]!.toUpperCase() + subject.slice(1)} challenge`).slice(0, 80);
    const expires = new Date(now.getTime() + this.cfg.CHALLENGE_TTL_DAYS * DAY);
    const row = await one<{ id: string }>(
      this.db,
      `INSERT INTO challenges (creator_id, exam_id, subject, title, question_version_ids, token, creator_correct, creator_total, show_score, source_session_id, expires_at, created_at)
       VALUES ($1,$2,$3,$4,$5::uuid[],$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
      [student.id, examId, subject, title, versions, token, correct, total, (input.showScore ?? false) && correct !== null, sessionId, expires, now],
    );
    return { id: row!.id, token, url: this.url(token), title, exam, subject, questions: versions.length, expiresAt: expires, showScore: (input.showScore ?? false) && correct !== null };
  }

  async mine(student: AuthUser) {
    const rows = await all<{ id: string; title: string; token: string; expires_at: Date; created_at: Date; questions: number; plays: string; beaten: string; creator_correct: number | null; creator_total: number | null }>(
      this.db,
      `SELECT c.id, c.title, c.token, c.expires_at, c.created_at, cardinality(c.question_version_ids) AS questions, c.creator_correct, c.creator_total,
              (SELECT count(*) FROM challenge_plays p WHERE p.challenge_id = c.id AND p.completed_at IS NOT NULL) AS plays,
              (SELECT count(*) FROM challenge_plays p WHERE p.challenge_id = c.id AND p.completed_at IS NOT NULL AND c.creator_total IS NOT NULL
                  AND p.percent > (c.creator_correct::numeric * 100 / c.creator_total)) AS beaten
       FROM challenges c WHERE c.creator_id = $1 ORDER BY c.created_at DESC LIMIT 50`,
      [student.id],
    );
    const now = this.clock.now();
    return {
      challenges: rows.map((r) => ({
        id: r.id,
        title: r.title,
        url: this.url(r.token),
        questions: r.questions,
        expiresAt: r.expires_at,
        active: r.expires_at > now,
        played: Number(r.plays),
        // friends who scored higher than you; only meaningful when your own score is known
        beatYou: r.creator_total === null ? null : Number(r.beaten),
      })),
    };
  }

  // ------------------------------------------------------------ the public link (no account)

  private async live(token: string): Promise<ChallengeRow> {
    const c = await one<ChallengeRow>(this.db, `${SELECT_CHALLENGE} WHERE c.token = $1`, [token]);
    if (!c || c.creator_status === "deleted" || c.creator_status === "suspended") return notFound("challenge_not_found");
    if (c.expires_at <= this.clock.now()) return fail(410, "challenge_expired", "This challenge has ended. Ask your friend for a new one.");
    return c;
  }

  private challengerPercent(c: ChallengeRow): number | null {
    return c.show_score && c.creator_total ? Math.round((Number(c.creator_correct) / c.creator_total) * 100) : null;
  }

  /** What the link page shows before anyone plays: who, how many questions, and (if they chose) their score. */
  async preview(token: string) {
    const c = await this.live(token);
    const plays = await one<{ n: string }>(this.db, "SELECT count(*)::text AS n FROM challenge_plays WHERE challenge_id = $1 AND completed_at IS NOT NULL", [c.id]);
    await this.analytics.track("challenge_link_opened", null, { challengeId: c.id });
    return {
      title: c.title,
      exam: c.exam_code,
      subject: c.subject,
      questions: c.question_version_ids.length,
      timeLimitSeconds: c.question_version_ids.length * SECONDS_PER_QUESTION,
      challenger: { nickname: c.creator_nickname, percent: this.challengerPercent(c) },
      played: Number(plays!.n),
      expiresAt: c.expires_at,
      referralCode: c.referral_code,
    };
  }

  /** Servable versions: approved ones, or ones only replaced by a newer version. A question pulled for being wrong is never shown. */
  private async versions(ids: string[]) {
    return all<{ id: string; question_id: string; subject: string; stem: string; options: string[]; correct_index: number; worked_solution: string | null; option_explanations: (string | null)[] | null }>(
      this.db,
      `SELECT id, question_id, subject, stem, options, correct_index, worked_solution, option_explanations FROM question_versions
       WHERE id = ANY($1::uuid[]) AND (status <> 'retired' OR retired_reason = 'superseded')`,
      [ids],
    );
  }

  async startPlay(token: string) {
    const c = await this.live(token);
    const now = this.clock.now();
    const n = await one<{ n: string }>(this.db, "SELECT count(*)::text AS n FROM challenge_plays WHERE challenge_id = $1", [c.id]);
    if (Number(n!.n) >= MAX_PLAYS_PER_CHALLENGE) return conflict("challenge_full", "This challenge has been played a lot already. Ask your friend for a new one.");
    const qs = await this.versions(c.question_version_ids);
    if (qs.length < 5) return conflict("challenge_unavailable", "This challenge is no longer available. Ask your friend for a new one.");
    const playToken = newToken(24);
    const seed = randomBytes(8).toString("hex");
    const play = await one<{ id: string }>(this.db, "INSERT INTO challenge_plays (challenge_id, token_hash, seed, started_at) VALUES ($1,$2,$3,$4) RETURNING id", [c.id, hash(playToken), seed, now]);
    const order = questionOrder(seed, "challenge", qs.map((q) => q.question_id));
    return {
      playId: play!.id,
      playToken,
      title: c.title,
      timeLimitSeconds: qs.length * SECONDS_PER_QUESTION,
      questions: order.map((qid, i) => {
        const q = qs.find((x) => x.question_id === qid)!;
        const o = optionOrder(seed, qid, q.options.length);
        return { position: i + 1, questionId: qid, subject: q.subject, stem: q.stem, options: o.map((idx) => q.options[idx]!) };
      }),
    };
  }

  private async playFor(c: ChallengeRow, playId: string, playToken: string) {
    const p = await one<{ id: string; user_id: string | null; seed: string; started_at: Date; completed_at: Date | null; correct: number | null; total: number | null; percent: string | null }>(
      this.db,
      "SELECT id, user_id, seed, started_at, completed_at, correct, total, percent FROM challenge_plays WHERE id = $1 AND challenge_id = $2 AND token_hash = $3",
      [playId, c.id, hash(playToken)],
    );
    return p ?? notFound("play_not_found");
  }

  private compare(c: ChallengeRow, percent: number) {
    const theirs = this.challengerPercent(c);
    return {
      challenger: c.creator_nickname,
      challengerPercent: theirs,
      outcome: theirs === null ? null : percent > theirs ? ("you_won" as const) : percent === theirs ? ("tie" as const) : ("they_won" as const),
    };
  }

  /** Marks the play: the server scores it, so a result cannot be edited on the device. */
  async submitPlay(token: string, playId: string, playToken: string, answers: { questionId: string; selectedPosition: number | null }[]) {
    const c = await this.live(token);
    const play = await this.playFor(c, playId, playToken);
    if (play.completed_at) return conflict("already_submitted", "You have already handed this in.");
    const now = this.clock.now();
    if (now.getTime() - play.started_at.getTime() > PLAY_WINDOW_MS) return fail(410, "play_expired", "That attempt took too long. Start again.");
    const qs = await this.versions(c.question_version_ids);
    const given = new Map(answers.map((a) => [a.questionId, a.selectedPosition]));

    let correct = 0;
    const review = qs.map((q) => {
      const order = optionOrder(play.seed, q.question_id, q.options.length);
      const pos = given.get(q.question_id) ?? null;
      const picked = pos === null || pos < 0 || pos >= order.length ? null : order[pos]!;
      const right = picked === q.correct_index;
      if (right) correct++;
      return {
        questionId: q.question_id,
        selectedPosition: picked === null ? null : pos,
        correctPosition: order.indexOf(q.correct_index),
        correct: right,
        explanation: shortExplanation({ workedSolution: q.worked_solution, optionExplanations: q.option_explanations, correctIndex: q.correct_index }),
      };
    });
    const total = qs.length;
    const percent = Math.round((correct / total) * 1000) / 10;
    const done = await this.db.query("UPDATE challenge_plays SET completed_at = $2, correct = $3, total = $4, percent = $5 WHERE id = $1 AND completed_at IS NULL RETURNING 1 AS x", [play.id, now, correct, total, percent]);
    if (done.rows.length === 0) return conflict("already_submitted", "You have already handed this in.");
    // a guest has no account and no personal data is attached: just that a stranger finished a challenge
    await this.analytics.track("challenge_completed_by_non_user", null, { challengeId: c.id, percent });
    return {
      correct,
      total,
      percent,
      ...this.compare(c, percent),
      review,
      join: { message: "Sign up free to keep your score, see your weak topics and challenge friends back.", referralCode: c.referral_code },
    };
  }

  /** After signing up, a player claims the play they made as a guest. The first claim also credits the challenger as the inviter. */
  async claim(student: AuthUser, token: string, playId: string, playToken: string) {
    const c = await this.live(token);
    const play = await this.playFor(c, playId, playToken);
    if (!play.completed_at) return conflict("play_not_finished", "Finish the challenge first.");
    if (play.user_id && play.user_id !== student.id) return conflict("already_claimed", "That result belongs to someone else.");
    const now = this.clock.now();
    const out = await this.db.tx(async (tx) => {
      if (!play.user_id) await tx.query("UPDATE challenge_plays SET user_id = $2, claimed_at = $3 WHERE id = $1 AND user_id IS NULL", [play.id, student.id, now]);
      let attributed = false;
      if (student.id !== c.creator_id) {
        const profile = await one<{ referred_by: string | null; joined_via: string }>(tx, "SELECT referred_by, joined_via FROM student_profiles WHERE user_id = $1 FOR UPDATE", [student.id]);
        const created = await one<{ created_at: Date }>(tx, "SELECT created_at FROM users WHERE id = $1", [student.id]);
        // only a brand-new account (within a week) that no one else invited counts as brought in by this challenge
        if (profile && !profile.referred_by && created && now.getTime() - created.created_at.getTime() <= 7 * DAY) {
          await tx.query("UPDATE student_profiles SET referred_by = $2, joined_via = 'challenge' WHERE user_id = $1", [student.id, c.creator_id]);
          const r = await tx.query("INSERT INTO referrals (referrer_id, referred_id, via, created_at) VALUES ($1,$2,'challenge',$3) ON CONFLICT (referred_id) DO NOTHING RETURNING 1 AS x", [c.creator_id, student.id, now]);
          attributed = r.rows.length > 0;
        }
      }
      const percent = Number(play.percent ?? 0);
      return { claimed: true, attributed, correct: play.correct, total: play.total, percent, ...this.compare(c, percent) };
    });
    if (out.attributed) await this.analytics.track("referral_sign_up", student.id, { via: "challenge" });
    return out;
  }
}
