import { Inject, Injectable } from "@nestjs/common";
import { isMinor, lagosDay } from "@a1/core";
import { DB, Db, all, one } from "../../db/db";
import { AuthUser } from "../../common/auth";
import { CLOCK, Clock } from "../../common/platform";
import { forbidden } from "../../common/errors";
import { AuthService } from "../auth/auth.service";

/**
 * The one place that decides whether a school (its teachers and admins) may see a student's results.
 * It is the SQL form of core `canViewResults` for the school roles: the student must hold an active seat
 * on a live licence of THIS school, be on this school's profile, and have a valid, un-withdrawn
 * `school_data_sharing` consent (a child's must come from a parent or the school, never from themselves).
 * Teachers are additionally limited to students in their own classes by the caller.
 */
@Injectable()
export class SharingService {
  constructor(@Inject(DB) private db: Db, @Inject(CLOCK) private clock: Clock, @Inject(AuthService) private auth: AuthService) {}

  async sharedWithSchool(schoolId: string, studentIds: string[], db: Db = this.db): Promise<Set<string>> {
    if (studentIds.length === 0) return new Set();
    const now = this.clock.now();
    const rows = await all<{ id: string }>(
      db,
      `SELECT u.id FROM users u
       JOIN student_profiles sp ON sp.user_id = u.id AND sp.school_id = $1
       JOIN licence_seats ls ON ls.student_id = u.id AND ls.released_at IS NULL
       JOIN school_licences l ON l.id = ls.licence_id AND l.school_id = $1 AND l.status = 'active' AND l.period_end >= $3::date
       WHERE u.id = ANY($2::uuid[]) AND u.deleted_at IS NULL AND u.status = 'active'
         AND EXISTS (
           SELECT 1 FROM consents c
           WHERE c.student_id = u.id AND c.purpose = 'school_data_sharing' AND c.withdrawn_at IS NULL AND c.granted_at <= $4
             AND (c.granted_by_type <> 'self' OR (u.date_of_birth IS NOT NULL AND u.date_of_birth <= ($3::date - interval '18 years')))
         )`,
      [schoolId, studentIds, lagosDay(now), now],
    );
    return new Set(rows.map((r) => r.id));
  }

  /** Every student of this school who currently shares results with it. Used for the licence-only school leaderboard. */
  async allSharedAt(schoolId: string): Promise<string[]> {
    const seated = await all<{ student_id: string }>(
      this.db,
      `SELECT ls.student_id FROM licence_seats ls JOIN school_licences l ON l.id = ls.licence_id
       WHERE l.school_id = $1 AND l.status = 'active' AND l.period_end >= $2::date AND ls.released_at IS NULL`,
      [schoolId, lagosDay(this.clock.now())],
    );
    return [...(await this.sharedWithSchool(schoolId, seated.map((s) => s.student_id)))];
  }

  // ------------------------------------------------------------ consent to share with the school

  /** A valid, un-withdrawn consent this student's school may rely on right now, if there is one. */
  async validConsentId(studentId: string, dateOfBirth: Date | null, db: Db = this.db): Promise<string | null> {
    const minor = dateOfBirth === null || isMinor(dateOfBirth, this.clock.now());
    const r = await one<{ id: string }>(
      db,
      `SELECT id FROM consents WHERE student_id = $1 AND purpose = 'school_data_sharing' AND withdrawn_at IS NULL ${minor ? "AND granted_by_type <> 'self'" : ""} ORDER BY granted_at DESC LIMIT 1`,
      [studentId],
    );
    return r?.id ?? null;
  }

  private async dob(studentId: string, db: Db = this.db): Promise<Date | null> {
    return (await one<{ date_of_birth: Date | null }>(db, "SELECT date_of_birth FROM users WHERE id = $1", [studentId]))?.date_of_birth ?? null;
  }

  /** An adult student agrees to share their results with their school. A child's parent or guardian must do it for them. */
  async studentAgrees(student: AuthUser) {
    const dob = await this.dob(student.id);
    if (dob === null || isMinor(dob, this.clock.now())) return forbidden("Ask a parent or guardian to agree to this for you.");
    if (await this.validConsentId(student.id, dob)) return { sharing: true };
    const policy = await this.auth.currentPolicyVersionId("results_sharing");
    await this.db.query(
      "INSERT INTO consents (student_id, purpose, granted_by_type, granted_by_user_id, method, policy_version_id, evidence, granted_at) VALUES ($1,'school_data_sharing','self',$1,'in_app',$2,'{}'::jsonb,$3)",
      [student.id, policy, this.clock.now()],
    );
    return { sharing: true };
  }

  /** Adults can stop sharing at any time. Children's sharing is stopped by their parent or guardian. */
  async studentStops(student: AuthUser) {
    const dob = await this.dob(student.id);
    if (dob === null || isMinor(dob, this.clock.now())) return forbidden("Ask your parent or guardian to change this.");
    await this.db.query("UPDATE consents SET withdrawn_at = $2 WHERE student_id = $1 AND purpose = 'school_data_sharing' AND withdrawn_at IS NULL", [student.id, this.clock.now()]);
    return { sharing: false };
  }

  async parentAgrees(parent: AuthUser, studentId: string) {
    const link = await one<{ id: string }>(this.db, "SELECT id FROM parent_links WHERE parent_id = $1 AND student_id = $2 AND status = 'active'", [parent.id, studentId]);
    if (!link) return forbidden("You are not linked to this student.");
    const dob = await this.dob(studentId);
    if (await this.validConsentId(studentId, dob)) return { sharing: true };
    const policy = await this.auth.currentPolicyVersionId("results_sharing");
    await this.db.query(
      "INSERT INTO consents (student_id, purpose, granted_by_type, granted_by_user_id, method, policy_version_id, evidence, granted_at) VALUES ($1,'school_data_sharing','parent',$2,'in_app_parent_account',$3,$4::jsonb,$5)",
      [studentId, parent.id, policy, JSON.stringify({ parent_link_id: link.id }), this.clock.now()],
    );
    return { sharing: true };
  }

  async status(student: AuthUser) {
    const dob = await this.dob(student.id);
    const consent = await this.validConsentId(student.id, dob);
    const seat = await one<{ school: string }>(
      this.db,
      `SELECT s.name AS school FROM licence_seats ls JOIN school_licences l ON l.id = ls.licence_id JOIN schools s ON s.id = l.school_id WHERE ls.student_id = $1 AND ls.released_at IS NULL`,
      [student.id],
    );
    return { sharing: consent !== null, school: seat?.school ?? null, canDecideAlone: dob !== null && !isMinor(dob, this.clock.now()) };
  }
}