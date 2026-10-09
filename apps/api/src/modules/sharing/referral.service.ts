import { Inject, Injectable } from "@nestjs/common";
import { QUALIFYING_SESSION_MIN_ANSWERS, addLagosDays, lagosDay, lagosDayStart } from "@a1/core";
import { DB, Db, all, one } from "../../db/db";
import { AuthUser } from "../../common/auth";
import { AppConfig, CLOCK, CONFIG, Clock } from "../../common/platform";
import { EntitlementService } from "../billing/entitlement.service";

/** Pending referrals older than this are closed without a reward. */
const PENDING_DAYS = 90;
const DAY = 86_400_000;

export type ReferralOutcome = "none" | "waiting" | "rewarded" | "rejected";

/**
 * Referrals (R1.10). A friend signs up with your code; once they have a confirmed account, a verified phone and a
 * server-validated diagnostic, you get free premium days, up to a cap each Lagos month. Nothing is rewarded for sign-ups alone.
 * Referred children are rewarded only after a parent has confirmed their account.
 */
@Injectable()
export class ReferralService {
  constructor(
    @Inject(DB) private db: Db,
    @Inject(CLOCK) private clock: Clock,
    @Inject(CONFIG) private cfg: AppConfig,
    @Inject(EntitlementService) private ent: EntitlementService,
  ) {}

  private link(code: string) {
    return `${this.cfg.PUBLIC_WEB_URL.replace(/\/$/, "")}/r/${code}`;
  }

  private monthRange(now: Date) {
    const first = `${lagosDay(now).slice(0, 7)}-01`;
    const next = addLagosDays(first, 32).slice(0, 7) + "-01";
    return { from: lagosDayStart(first), to: lagosDayStart(next) };
  }

  /** Rewards a referrer has been given this Lagos month. */
  private async rewardedThisMonth(referrerId: string, db: Db = this.db): Promise<number> {
    const m = this.monthRange(this.clock.now());
    const r = await one<{ n: string }>(db, "SELECT count(*)::text AS n FROM referrals WHERE referrer_id = $1 AND status = 'rewarded' AND rewarded_at >= $2 AND rewarded_at < $3", [referrerId, m.from, m.to]);
    return Number(r!.n);
  }

  /** The student's own code, link and how it is going. */
  async mine(student: AuthUser) {
    const profile = await one<{ referral_code: string }>(this.db, "SELECT referral_code FROM student_profiles WHERE user_id = $1", [student.id]);
    const code = profile?.referral_code ?? "";
    const rows = await all<{ nickname: string; status: string; reward_days: number | null; created_at: Date; via: string }>(
      this.db,
      "SELECT u.nickname, r.status, r.reward_days, r.created_at, r.via FROM referrals r JOIN users u ON u.id = r.referred_id WHERE r.referrer_id = $1 ORDER BY r.created_at DESC LIMIT 100",
      [student.id],
    );
    const count = (s: string) => rows.filter((r) => r.status === s).length;
    const month = await this.rewardedThisMonth(student.id);
    return {
      code,
      link: code ? this.link(code) : null,
      reward: { daysPerFriend: this.cfg.REFERRAL_REWARD_DAYS, monthlyCap: this.cfg.REFERRAL_MONTHLY_CAP },
      thisMonth: { rewarded: month, remaining: Math.max(0, this.cfg.REFERRAL_MONTHLY_CAP - month) },
      totals: { signedUp: count("signed_up"), diagnosticDone: count("diagnostic_done"), rewarded: count("rewarded"), notRewarded: count("rejected") },
      daysEarned: rows.reduce((t, r) => t + (r.status === "rewarded" ? (r.reward_days ?? 0) : 0), 0),
      // a friend's nickname only; the reason a reward was withheld stays with support
      friends: rows.map((r) => ({ nickname: r.nickname, status: r.status === "rejected" ? "not_rewarded" : r.status, joinedOn: lagosDay(r.created_at), via: r.via })),
    };
  }

  /** What a friend sees when they open a referral link. It reveals the inviter's nickname only, and nothing for an unknown code. */
  async landing(rawCode: string) {
    const r = await one<{ nickname: string; code: string }>(
      this.db,
      "SELECT u.nickname, p.referral_code AS code FROM student_profiles p JOIN users u ON u.id = p.user_id WHERE p.referral_code = $1 AND u.status = 'active' AND u.deleted_at IS NULL",
      [rawCode.trim().toUpperCase()],
    );
    return r
      ? { valid: true, code: r.code, inviter: r.nickname, message: `${r.nickname} invited you to A1 Squad. Start with a free diagnostic test.` }
      : { valid: false, code: null, inviter: null, message: "Start with a free diagnostic test." };
  }

  /** Called after a student finishes any session, and by the sweep. Best-effort and idempotent. */
  async evaluate(referredId: string): Promise<ReferralOutcome> {
    const now = this.clock.now();
    return this.db.tx(async (tx) => {
      const ref = await one<{ id: string; referrer_id: string; status: string }>(tx, "SELECT id, referrer_id, status FROM referrals WHERE referred_id = $1 FOR UPDATE", [referredId]);
      if (!ref) return "none" as const;
      if (ref.status === "rewarded") return "rewarded" as const;
      if (ref.status === "rejected") return "rejected" as const;

      const referred = await one<{ status: string; phone: string | null; deleted_at: Date | null }>(tx, "SELECT status, phone, deleted_at FROM users WHERE id = $1", [referredId]);
      if (!referred || referred.deleted_at) return this.reject(tx, ref.id, "referred_deleted");
      // a child waiting for a parent has not finished joining yet; keep waiting
      if (referred.status !== "active") return referred.status === "pending_consent" ? ("waiting" as const) : this.reject(tx, ref.id, "referred_" + referred.status);

      const diagnostic = await one(
        tx,
        `SELECT 1 FROM session_results r WHERE r.student_id = $1 AND r.kind = 'diagnostic' AND r.server_validated
           AND (SELECT count(*) FROM attempts a WHERE a.session_id = r.session_id) >= $2 LIMIT 1`,
        [referredId, QUALIFYING_SESSION_MIN_ANSWERS],
      );
      if (!diagnostic) return "waiting" as const;
      if (ref.status === "signed_up") await tx.query("UPDATE referrals SET status = 'diagnostic_done' WHERE id = $1", [ref.id]);

      if (!referred.phone) return this.reject(tx, ref.id, "no_verified_phone");
      const referrer = await one<{ status: string; deleted_at: Date | null }>(tx, "SELECT status, deleted_at FROM users WHERE id = $1", [ref.referrer_id]);
      if (!referrer || referrer.deleted_at || referrer.status !== "active") return this.reject(tx, ref.id, "referrer_inactive");
      if ((await this.rewardedThisMonth(ref.referrer_id, tx)) >= this.cfg.REFERRAL_MONTHLY_CAP) return this.reject(tx, ref.id, "monthly_cap");

      const exam = await one<{ exam_id: string }>(
        tx,
        "SELECT ed.exam_id FROM student_exams se JOIN exam_editions ed ON ed.id = se.exam_edition_id WHERE se.student_id = $1 ORDER BY se.is_primary DESC LIMIT 1",
        [ref.referrer_id],
      );
      const days = this.cfg.REFERRAL_REWARD_DAYS;
      await this.ent.grant({ userId: ref.referrer_id, plan: "weekly", examId: exam?.exam_id ?? null, startsAt: now, expiresAt: new Date(now.getTime() + days * DAY), source: "referral", sourceRef: ref.id }, tx);
      await tx.query("UPDATE referrals SET status = 'rewarded', reward_days = $2, rewarded_at = $3 WHERE id = $1", [ref.id, days, now]);
      return "rewarded" as const;
    });
  }

  private async reject(tx: Db, id: string, flag: string): Promise<ReferralOutcome> {
    await tx.query("UPDATE referrals SET status = 'rejected', fraud_flags = array_append(fraud_flags, $2) WHERE id = $1", [id, flag]);
    return "rejected";
  }

  /** Picks up referrals that became eligible without a new session (a parent confirmed a child), and closes stale ones. */
  async runDue(): Promise<{ checked: number; rewarded: number; closed: number }> {
    const now = this.clock.now();
    const stale = await this.db.query("UPDATE referrals SET status = 'rejected', fraud_flags = array_append(fraud_flags, 'expired') WHERE status IN ('signed_up','diagnostic_done') AND created_at < $1 RETURNING 1 AS x", [new Date(now.getTime() - PENDING_DAYS * DAY)]);
    const pending = await all<{ referred_id: string }>(this.db, "SELECT referred_id FROM referrals WHERE status IN ('signed_up','diagnostic_done') ORDER BY created_at LIMIT 500");
    let rewarded = 0;
    for (const p of pending) if ((await this.evaluate(p.referred_id)) === "rewarded") rewarded++;
    return { checked: pending.length, rewarded, closed: stale.rows.length };
  }

  /** For the KPI dashboard (M9): referral sign-ups per existing user. */
  async kpi(from: Date, to: Date) {
    const r = await one<{ signups: string; rewarded: string; referrers: string; students: string }>(
      this.db,
      `SELECT (SELECT count(*) FROM referrals WHERE created_at >= $1 AND created_at < $2)::text AS signups,
              (SELECT count(*) FROM referrals WHERE status = 'rewarded' AND rewarded_at >= $1 AND rewarded_at < $2)::text AS rewarded,
              (SELECT count(DISTINCT referrer_id) FROM referrals WHERE created_at >= $1 AND created_at < $2)::text AS referrers,
              (SELECT count(*) FROM users u JOIN user_roles ur ON ur.user_id = u.id AND ur.role = 'student' WHERE u.created_at < $2 AND u.deleted_at IS NULL)::text AS students`,
      [from, to],
    );
    const signups = Number(r!.signups);
    const students = Number(r!.students);
    return { referralSignups: signups, rewarded: Number(r!.rewarded), activeReferrers: Number(r!.referrers), students, newUsersPerExistingUser: students === 0 ? 0 : Math.round((signups / students) * 1000) / 1000 };
  }
}
