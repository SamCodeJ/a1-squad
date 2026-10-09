import { Inject, Injectable } from "@nestjs/common";
import {
  BoardCandidate,
  ExamId,
  LeaderboardMeasure,
  LeaderboardPeriod,
  PeriodRange,
  QUALIFYING_SESSION_MIN_ANSWERS,
  ScoredResult,
  improvementGain,
  lagosDay,
  periodRange,
  rankBoard,
} from "@a1/core";
import { DB, Db, all, one } from "../../db/db";
import { AppConfig, CLOCK, CONFIG, Clock } from "../../common/platform";
import { TtlCache } from "../../common/ttl-cache";
import { badRequest } from "../../common/errors";
import { dayString } from "../billing/pass.service";
import { ExamCatalog } from "../exams/exam-catalog.service";

export interface BoardResult {
  exam: ExamId;
  measure: LeaderboardMeasure;
  period: { name: LeaderboardPeriod; from: string; to: string };
  /** What the number means, so every screen words it the same way. */
  unit: "percent_points" | "active_days" | "questions";
  entries: { rank: number; nickname: string; value: number; you: boolean }[];
  you: { rank: number; value: number } | null;
  ranked: number;
}

const UNITS = { improved: "percent_points", consistency: "active_days", correct: "questions" } as const;
const TOP = 20;
/** National boards rank at most this many students per measure (a load guard); each board is also cached (LEADERBOARD_CACHE_SECONDS). */
const NATIONAL_FETCH = 500;

/**
 * Leaderboards (R1.8). Only server-validated, FIRST-attempt data counts; students who stepped off the boards, and accounts that are
 * not active, never appear. A board lists nicknames and numbers only. Who may see which board is decided by the caller.
 */
@Injectable()
export class LeaderboardService {
  constructor(
    @Inject(DB) private db: Db,
    @Inject(CLOCK) private clock: Clock,
    @Inject(ExamCatalog) private catalog: ExamCatalog,
    @Inject(CONFIG) private cfg: AppConfig,
  ) {}

  /** Everyone sees the same national board, so it is computed once a minute, however many ask. */
  private national = new TtlCache<BoardCandidate[]>(100);

  /** The date range for a period. The season is the exam's current (or latest) season. */
  async range(period: LeaderboardPeriod, examId: string): Promise<PeriodRange> {
    const now = this.clock.now();
    let season: { startsOn: string; endsOn: string } | null = null;
    if (period === "season") {
      const s = await one<{ starts_on: Date | string; ends_on: Date | string }>(
        this.db,
        `SELECT s.starts_on, s.ends_on FROM seasons s JOIN exam_editions ed ON ed.id = s.exam_edition_id
         WHERE ed.exam_id = $1 AND ed.active AND s.starts_on <= $2::date ORDER BY s.ends_on DESC LIMIT 1`,
        [examId, lagosDay(now)],
      );
      if (s) season = { startsOn: dayString(s.starts_on), endsOn: dayString(s.ends_on) };
    }
    return periodRange(period, now, season) ?? badRequest("no_season", "There is no season set up for this exam yet, so try this week or this month.");
  }

  private async values(measure: LeaderboardMeasure, examId: string, r: PeriodRange, ids: string[] | null): Promise<BoardCandidate[]> {
    const eligible = `JOIN users u ON u.id = X.student_id AND u.status = 'active' AND u.deleted_at IS NULL
                      JOIN student_profiles sp ON sp.user_id = u.id AND sp.show_on_leaderboards`;
    if (measure === "correct") {
      const rows = await all<{ id: string; nickname: string; v: number }>(
        this.db,
        `SELECT a.student_id AS id, u.nickname, count(*)::int AS v
         FROM attempts a JOIN exam_sessions s ON s.id = a.session_id JOIN exam_editions ed ON ed.id = s.exam_edition_id ${eligible.replaceAll("X.", "a.")}
         WHERE ed.exam_id = $1 AND a.correct AND a.server_validated AND a.created_at >= $2 AND a.created_at < $3
           AND ($4::uuid[] IS NULL OR a.student_id = ANY($4::uuid[]))
           AND a.id = (SELECT min(x.id) FROM attempts x WHERE x.student_id = a.student_id AND x.question_id = a.question_id)
         GROUP BY a.student_id, u.nickname ORDER BY v DESC LIMIT ${ids ? 1000 : NATIONAL_FETCH}`,
        [examId, r.from, r.to, ids],
      );
      return rows.map((x) => ({ id: x.id, nickname: x.nickname, value: x.v }));
    }
    if (measure === "consistency") {
      const rows = await all<{ id: string; nickname: string; v: number }>(
        this.db,
        `SELECT q.student_id AS id, u.nickname, count(DISTINCT q.day)::int AS v FROM (
           SELECT s.student_id, (s.submitted_at AT TIME ZONE 'Africa/Lagos')::date AS day
           FROM exam_sessions s JOIN exam_editions ed ON ed.id = s.exam_edition_id
           WHERE ed.exam_id = $1 AND s.status IN ('submitted','auto_submitted') AND s.submitted_at >= $2 AND s.submitted_at < $3
             AND ($4::uuid[] IS NULL OR s.student_id = ANY($4::uuid[]))
             AND (SELECT count(*) FROM attempts a WHERE a.session_id = s.id) >= ${QUALIFYING_SESSION_MIN_ANSWERS}) q
         ${eligible.replaceAll("X.", "q.")}
         GROUP BY q.student_id, u.nickname ORDER BY v DESC LIMIT ${ids ? 1000 : NATIONAL_FETCH}`,
        [examId, r.from, r.to, ids],
      );
      return rows.map((x) => ({ id: x.id, nickname: x.nickname, value: x.v }));
    }
    // improved: newest eligible test in the period against the one before it
    const rows = await all<{ id: string; nickname: string; taken_at: Date; pct: string }>(
      this.db,
      `SELECT x.student_id AS id, u.nickname, x.taken_at, x.overall_percent AS pct
       FROM session_results x JOIN exam_editions ed ON ed.id = x.exam_edition_id ${eligible.replaceAll("X.", "x.")}
       WHERE ed.exam_id = $1 AND ((x.kind = 'full_mock' AND x.eligible_for_prediction) OR x.kind = 'diagnostic') AND x.taken_at < $3
         AND ($4::uuid[] IS NULL OR x.student_id = ANY($4::uuid[]))
         AND x.student_id IN (SELECT student_id FROM session_results WHERE taken_at >= $2 AND taken_at < $3)
       ORDER BY x.student_id, x.taken_at`,
      [examId, r.from, r.to, ids],
    );
    const by = new Map<string, { nickname: string; results: ScoredResult[] }>();
    for (const row of rows) {
      const e = by.get(row.id) ?? { nickname: row.nickname, results: [] };
      e.results.push({ at: row.taken_at, percent: Number(row.pct) });
      by.set(row.id, e);
    }
    const out: BoardCandidate[] = [];
    for (const [id, e] of by) {
      const gain = improvementGain(e.results, r.from, r.to);
      if (gain !== null) out.push({ id, nickname: e.nickname, value: gain });
    }
    return out;
  }

  /** `ids` = the students on the board (a group, a school); null = every student (national). */
  async board(f: { examCode: ExamId; measure: LeaderboardMeasure; period: LeaderboardPeriod; ids: string[] | null; viewerId?: string; limit?: number }): Promise<BoardResult> {
    const edition = await this.catalog.getActive(f.examCode);
    const range = await this.range(f.period, edition.examId);
    const load = () => this.values(f.measure, edition.examId, range, f.ids);
    const candidates =
      f.ids !== null && f.ids.length === 0
        ? []
        : f.ids === null
          ? await this.national.getOrLoad(`${edition.examId}:${f.measure}:${range.fromDay}:${range.toDay}`, this.clock.now(), this.cfg.LEADERBOARD_CACHE_SECONDS * 1000, load)
          : await load();
    const ranked = rankBoard(candidates);
    const me = f.viewerId ? ranked.find((r) => r.id === f.viewerId) : undefined;
    return {
      exam: f.examCode,
      measure: f.measure,
      period: { name: f.period, from: range.fromDay, to: range.toDay },
      unit: UNITS[f.measure],
      entries: ranked.slice(0, f.limit ?? TOP).map((r) => ({ rank: r.rank, nickname: r.nickname, value: r.value, you: r.id === f.viewerId })),
      you: me ? { rank: me.rank, value: me.value } : null,
      ranked: ranked.length,
    };
  }
}
