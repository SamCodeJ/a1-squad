import { Inject, Injectable } from "@nestjs/common";
import { Kobo, PurchasablePlan, lagosDay, lagosDayStart } from "@a1/core";
import { DB, Db, all, one } from "../../db/db";
import { CLOCK, Clock } from "../../common/platform";
import { conflict, notFound } from "../../common/errors";
import { EntitlementService } from "./entitlement.service";
import { BillingSettingsService } from "./billing-settings.service";

export interface ExamRow {
  id: string;
  code: string;
  name: string;
}

export interface SeasonRow {
  id: string;
  examId: string;
  startsOn: string;
  endsOn: string;
  earlyBirdUntil: string | null;
  earlyBirdPriceKobo: Kobo | null;
}

/** A date column as "YYYY-MM-DD", whether the driver returned a Date or a string. */
export const dayString = (v: Date | string): string => (typeof v === "string" ? v.slice(0, 10) : v.toISOString().slice(0, 10));

/** Seasons, and working out when a pass starts and ends. Shared by card payments, vouchers and admin grants. */
@Injectable()
export class PassService {
  constructor(
    @Inject(DB) private db: Db,
    @Inject(CLOCK) private clock: Clock,
    @Inject(EntitlementService) private ent: EntitlementService,
    @Inject(BillingSettingsService) private settings: BillingSettingsService,
  ) {}

  async exam(code: string, db: Db = this.db): Promise<ExamRow> {
    const e = await one<ExamRow>(db, "SELECT id, code, name FROM exams WHERE code = $1", [code]);
    return e ?? notFound("exam_not_found");
  }

  /** The current or next season for an exam: the one that has not ended yet and starts soonest. */
  async seasonFor(examId: string, db: Db = this.db): Promise<SeasonRow | null> {
    const today = lagosDay(this.clock.now());
    const r = await one<{ id: string; exam_id: string; starts_on: Date | string; ends_on: Date | string; early_bird_until: Date | string | null; early_bird_price_kobo: string | number | null }>(
      db,
      `SELECT s.id, ed.exam_id, s.starts_on, s.ends_on, s.early_bird_until, s.early_bird_price_kobo
       FROM seasons s JOIN exam_editions ed ON ed.id = s.exam_edition_id
       WHERE ed.exam_id = $1 AND ed.active AND s.ends_on >= $2::date ORDER BY s.starts_on LIMIT 1`,
      [examId, today],
    );
    if (!r) return null;
    return {
      id: r.id,
      examId: r.exam_id,
      startsOn: dayString(r.starts_on),
      endsOn: dayString(r.ends_on),
      earlyBirdUntil: r.early_bird_until ? dayString(r.early_bird_until) : null,
      earlyBirdPriceKobo: r.early_bird_price_kobo === null ? null : Number(r.early_bird_price_kobo),
    };
  }

  /** A season pass lasts until the end of the season's last day (Lagos time). */
  seasonEnd(season: SeasonRow): Date {
    return new Date(lagosDayStart(season.endsOn).getTime() + 86_400_000);
  }

  /** Does this student already hold a Season Pass for this exam? */
  async hasSeasonPass(userId: string, examId: string, db: Db = this.db): Promise<boolean> {
    const r = await one(db, "SELECT 1 FROM subscriptions WHERE user_id = $1 AND plan = 'season' AND status <> 'expired' AND expires_at > $2 AND (exam_id = $3 OR exam_id IS NULL)", [userId, this.clock.now(), examId]);
    return !!r;
  }

  /** When would a new pass of this kind start and end for this student? Weekly passes stack end-to-end. */
  async window(plan: PurchasablePlan, userId: string, examId: string, season: SeasonRow | null, db: Db = this.db): Promise<{ startsAt: Date; expiresAt: Date }> {
    const now = this.clock.now();
    if (plan === "season") {
      if (!season) return conflict("no_active_season", "There is no season open for this exam yet.");
      const end = this.seasonEnd(season);
      if (end <= now) return conflict("season_ended", "That season has finished.");
      return { startsAt: now, expiresAt: end };
    }
    const price = (await this.settings.prices(db)).weekly;
    const last = await one<{ expires_at: Date }>(
      db,
      "SELECT max(expires_at) AS expires_at FROM subscriptions WHERE user_id = $1 AND plan = 'weekly' AND status <> 'expired' AND expires_at > $2 AND (exam_id = $3 OR exam_id IS NULL)",
      [userId, now, examId],
    );
    const startsAt = last?.expires_at && new Date(last.expires_at) > now ? new Date(last.expires_at) : now;
    return { startsAt, expiresAt: new Date(startsAt.getTime() + (price.durationDays ?? 7) * 86_400_000) };
  }

  async grant(p: { userId: string; plan: PurchasablePlan; examId: string; season: SeasonRow | null; source: "payment" | "voucher" | "admin"; sourceRef: string }, db: Db = this.db) {
    const w = await this.window(p.plan, p.userId, p.examId, p.season, db);
    const id = await this.ent.grant({ userId: p.userId, plan: p.plan, examId: p.examId, startsAt: w.startsAt, expiresAt: w.expiresAt, source: p.source, sourceRef: p.sourceRef }, db);
    return { subscriptionId: id, ...w };
  }

  async listSeasons(db: Db = this.db) {
    return all<{ id: string; exam: string; year: number; starts_on: Date | string; ends_on: Date | string; early_bird_until: Date | string | null; early_bird_price_kobo: string | number | null }>(
      db,
      `SELECT s.id, e.code AS exam, ed.year, s.starts_on, s.ends_on, s.early_bird_until, s.early_bird_price_kobo
       FROM seasons s JOIN exam_editions ed ON ed.id = s.exam_edition_id JOIN exams e ON e.id = ed.exam_id ORDER BY e.code, s.starts_on`,
    );
  }
}
