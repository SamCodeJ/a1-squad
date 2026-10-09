import { Inject, Injectable } from "@nestjs/common";
import { EffortEvent, awardXp, lagosDay } from "@a1/core";
import { DB, Db, one } from "../../db/db";

/**
 * Effort rewards. XP is earned by learning actions only (see core/rewards.ts),
 * is capped per Lagos day, and every award is idempotent on (student, reason, ref).
 * Nothing here feeds the predicted score.
 */
@Injectable()
export class XpService {
  constructor(@Inject(DB) private db: Db) {}

  /** Returns the XP actually added (0 if it was capped, worth nothing, or already given). */
  async award(tx: Db, studentId: string, ev: EffortEvent, ref: { type: string; id: string }, at: Date): Promise<number> {
    const day = lagosDay(at);
    const earned = Number((await one<{ n: string }>(tx, "SELECT coalesce(sum(delta),0)::text AS n FROM xp_ledger WHERE student_id = $1 AND lagos_day = $2", [studentId, day]))!.n);
    // the comeback reward doubles what is earned, but never past the daily cap
    const boost = await one<{ m: number }>(tx, "SELECT max(multiplier) AS m FROM xp_boosts WHERE student_id = $1 AND valid_from <= $2 AND valid_until > $2", [studentId, at]);
    const { awarded } = awardXp(ev, earned, boost?.m ?? 1);
    if (awarded <= 0) return 0;
    const r = await tx.query("INSERT INTO xp_ledger (student_id, delta, reason, ref_type, ref_id, lagos_day, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING RETURNING id", [studentId, awarded, ev.kind, ref.type, ref.id, day, at]);
    return r.rows.length ? awarded : 0;
  }

  async total(studentId: string, db: Db = this.db): Promise<number> {
    return Number((await one<{ n: string }>(db, "SELECT coalesce(sum(delta),0)::text AS n FROM xp_ledger WHERE student_id = $1", [studentId]))!.n);
  }
}
