import { Inject, Injectable, Logger } from "@nestjs/common";
import { verifyPassword } from "@a1/core";
import { AuditService } from "../../common/audit.service";
import { AuthUser } from "../../common/auth";
import { conflict, forbidden, notFound } from "../../common/errors";
import { AppConfig, CLOCK, CONFIG, Clock } from "../../common/platform";
import { DB, Db, all, one } from "../../db/db";

const DAY = 86_400_000;
/** The law gives a response window; we answer exports immediately and carry out deletions after the cooling-off period. */
const RESPONSE_DAYS = 30;
const MAX_EXPORTS_PER_DAY = 3;

/** Columns that are secrets or only meaningful to the server; they never leave in an export. */
const NEVER_EXPORT = ["password_hash", "token_hash", "code_hash", "token", "file_key", "ip", "data"];

/**
 * Everything we hold about a person, found by one column. `erase` says what a deletion does:
 *  - "delete": the rows are removed.
 *  - "keep": the rows stay but only point at an anonymised account (records the law or the business has to keep, and learning
 *    data that identifies no one once the name, contact details, birth date and profile are gone).
 */
export const PERSONAL_DATA_HOLDINGS: { table: string; column: string; erase: "delete" | "keep"; label: string }[] = [
  { table: "user_roles", column: "user_id", erase: "delete", label: "roles" },
  { table: "student_profiles", column: "user_id", erase: "delete", label: "student profile" },
  { table: "student_exams", column: "student_id", erase: "delete", label: "exams and subjects chosen" },
  { table: "parent_links", column: "student_id", erase: "delete", label: "parent links (as student)" },
  { table: "parent_links", column: "parent_id", erase: "delete", label: "parent links (as parent)" },
  { table: "parent_reports", column: "student_id", erase: "delete", label: "weekly parent reports (about you)" },
  { table: "parent_reports", column: "parent_id", erase: "delete", label: "weekly parent reports (received)" },
  { table: "consents", column: "student_id", erase: "keep", label: "consent records" },
  { table: "policy_acceptances", column: "user_id", erase: "keep", label: "terms and privacy accepted" },
  { table: "consent_requests", column: "student_id", erase: "delete", label: "parent consent requests" },
  { table: "teacher_verifications", column: "user_id", erase: "delete", label: "teacher verification" },
  { table: "licence_seats", column: "student_id", erase: "delete", label: "school seat" },
  { table: "class_members", column: "student_id", erase: "delete", label: "classes joined" },
  { table: "friend_group_members", column: "student_id", erase: "delete", label: "friend groups" },
  { table: "invite_codes", column: "owner_id", erase: "delete", label: "invite codes" },
  { table: "student_targets", column: "student_id", erase: "delete", label: "targets" },
  { table: "predictions", column: "student_id", erase: "delete", label: "predicted scores" },
  { table: "report_jobs", column: "student_id", erase: "delete", label: "report requests" },
  { table: "readiness_reports", column: "student_id", erase: "delete", label: "readiness reports" },
  { table: "daily_plans", column: "student_id", erase: "delete", label: "daily plans" },
  { table: "revenge_items", column: "student_id", erase: "delete", label: "revenge rounds" },
  { table: "mistake_bank", column: "student_id", erase: "delete", label: "mistake bank" },
  { table: "xp_ledger", column: "student_id", erase: "delete", label: "XP" },
  { table: "xp_boosts", column: "student_id", erase: "delete", label: "XP boosts" },
  { table: "point_spends", column: "student_id", erase: "delete", label: "practice points spent" },
  { table: "student_badges", column: "student_id", erase: "delete", label: "badges" },
  { table: "qotd_answers", column: "student_id", erase: "delete", label: "question of the day answers" },
  { table: "share_cards", column: "student_id", erase: "delete", label: "share cards" },
  { table: "challenges", column: "creator_id", erase: "delete", label: "challenges you made" },
  { table: "challenge_plays", column: "user_id", erase: "delete", label: "challenges you played" },
  { table: "referrals", column: "referrer_id", erase: "delete", label: "friends you invited" },
  { table: "referrals", column: "referred_id", erase: "delete", label: "who invited you" },
  { table: "real_results", column: "student_id", erase: "delete", label: "real exam results" },
  { table: "result_submissions", column: "student_id", erase: "delete", label: "real result submissions" },
  { table: "push_devices", column: "user_id", erase: "delete", label: "devices for notifications" },
  { table: "notification_prefs", column: "user_id", erase: "delete", label: "notification settings" },
  { table: "notifications", column: "user_id", erase: "delete", label: "notifications" },
  { table: "analytics_events", column: "user_id", erase: "delete", label: "usage events" },
  { table: "subscriptions", column: "user_id", erase: "keep", label: "passes" },
  { table: "payments", column: "payer_id", erase: "keep", label: "payments made" },
  { table: "payments", column: "student_id", erase: "keep", label: "payments for you" },
  { table: "exam_sessions", column: "student_id", erase: "keep", label: "tests taken" },
  { table: "attempts", column: "student_id", erase: "keep", label: "answers given" },
  { table: "session_results", column: "student_id", erase: "keep", label: "test results" },
];

export interface DataRequestView {
  id: string;
  kind: "export" | "delete";
  status: string;
  requestedAt: Date;
  /** Deletions: the earliest moment it is carried out. */
  executeAfter: Date | null;
  completedAt: Date | null;
  cancelledAt: Date | null;
  requestedBy: "self" | "parent";
}

/** Export and deletion of personal data (NDPA data-subject rights): by the person, or by a linked parent for a child. */
@Injectable()
export class PrivacyService {
  private log = new Logger("privacy");
  constructor(
    @Inject(DB) private db: Db,
    @Inject(CLOCK) private clock: Clock,
    @Inject(CONFIG) private cfg: AppConfig,
    @Inject(AuditService) private audit: AuditService,
  ) {}

  // ------------------------------------------------------------ who may act

  /** The subject is the caller, or a child the caller is an active parent of. */
  private async subjectFor(actor: AuthUser, studentId: string | undefined): Promise<{ id: string; by: "self" | "parent" }> {
    if (!studentId || studentId === actor.id) return { id: actor.id, by: "self" };
    const link = await one(this.db, "SELECT 1 FROM parent_links WHERE parent_id = $1 AND student_id = $2 AND status = 'active'", [actor.id, studentId]);
    // an unlinked id looks exactly like an unknown one
    if (!link) return notFound("student_not_found");
    return { id: studentId, by: "parent" };
  }

  /** Asking for something as irreversible as a deletion needs the password again (when there is one). */
  private async reauthenticate(actor: AuthUser, password: string | undefined) {
    const u = await one<{ password_hash: string | null }>(this.db, "SELECT password_hash FROM users WHERE id = $1", [actor.id]);
    if (!u?.password_hash) return; // phone-code accounts have no password; the signed-in session and the typed confirmation are the check
    if (!password || !(await verifyPassword(password, u.password_hash))) return forbidden("That password is not right.");
  }

  // ------------------------------------------------------------ export

  /** Everything held about the person, as one document. Secrets and server-only columns are left out. */
  async export(actor: AuthUser, studentId?: string) {
    const subject = await this.subjectFor(actor, studentId);
    const now = this.clock.now();
    const recent = await one<{ n: string }>(this.db, "SELECT count(*)::text AS n FROM data_requests WHERE user_id = $1 AND kind = 'export' AND created_at > $2", [subject.id, new Date(now.getTime() - DAY)]);
    if (Number(recent!.n) >= MAX_EXPORTS_PER_DAY) return conflict("export_limit", "You can download your data up to 3 times a day. Please try again tomorrow.");

    const user = await one<Record<string, unknown>>(this.db, "SELECT to_jsonb(u) - $2::text[] AS doc FROM users u WHERE u.id = $1", [subject.id, NEVER_EXPORT]);
    if (!user) return notFound("student_not_found");
    const sections: Record<string, unknown[]> = {};
    for (const h of PERSONAL_DATA_HOLDINGS) {
      const rows = await all<{ doc: unknown }>(this.db, `SELECT to_jsonb(t) - $2::text[] AS doc FROM ${h.table} t WHERE t.${h.column} = $1`, [subject.id, NEVER_EXPORT]);
      if (rows.length) (sections[h.label] ??= []).push(...rows.map((r) => r.doc));
    }
    await this.db.query("INSERT INTO data_requests (user_id, kind, requested_by, status, due_by, completed_at, created_at) VALUES ($1,'export',$2,'done',$3,$4,$4)", [subject.id, actor.id, new Date(now.getTime() + RESPONSE_DAYS * DAY), now]);
    return {
      generatedAt: now,
      about: "Everything A1 Squad holds about this account, as of the time above. Passwords, security tokens and internal keys are not included.",
      account: (user as unknown as { doc: unknown }).doc,
      data: sections,
    };
  }

  // ------------------------------------------------------------ deletion

  async requestDeletion(actor: AuthUser, input: { studentId?: string; password?: string }, ip?: string): Promise<DataRequestView & { message: string }> {
    const subject = await this.subjectFor(actor, input.studentId);
    await this.reauthenticate(actor, input.password);
    const now = this.clock.now();
    const executeAfter = new Date(now.getTime() + this.cfg.ACCOUNT_DELETION_GRACE_DAYS * DAY);
    const live = await one(this.db, "SELECT 1 FROM data_requests WHERE user_id = $1 AND kind = 'delete' AND status IN ('open','processing')", [subject.id]);
    if (live) return conflict("deletion_already_requested", "A deletion is already scheduled for this account.");
    const row = await one<{ id: string }>(
      this.db,
      "INSERT INTO data_requests (user_id, kind, requested_by, status, due_by, execute_after, created_at) VALUES ($1,'delete',$2,'open',$3,$4,$5) RETURNING id",
      [subject.id, actor.id, new Date(now.getTime() + RESPONSE_DAYS * DAY), executeAfter, now],
    );
    await this.audit.recordIfRequired(actor, subject.by === "self" ? "account:delete_own" : "consent:manage_child", { type: "data_request", id: row!.id }, { after: { kind: "delete", subject: subject.id, executeAfter } }, ip);
    if (this.cfg.ACCOUNT_DELETION_GRACE_DAYS === 0) await this.runDue();
    const view = await this.view(row!.id);
    return { ...view, message: this.cfg.ACCOUNT_DELETION_GRACE_DAYS === 0 ? "Your account has been deleted." : `Your account will be deleted on ${executeAfter.toISOString().slice(0, 10)}. You can cancel before then.` };
  }

  async cancelDeletion(actor: AuthUser, requestId: string) {
    const r = await one<{ user_id: string; requested_by: string; status: string; kind: string }>(this.db, "SELECT user_id, requested_by, status, kind FROM data_requests WHERE id = $1", [requestId]);
    // only whoever asked may cancel; to anyone else it does not exist
    if (!r || r.kind !== "delete" || r.requested_by !== actor.id) return notFound("data_request_not_found");
    const done = await this.db.query("UPDATE data_requests SET status = 'cancelled', cancelled_at = $2 WHERE id = $1 AND status = 'open' RETURNING 1 AS x", [requestId, this.clock.now()]);
    if (done.rows.length === 0) return conflict("too_late", "This deletion can no longer be cancelled.");
    return this.view(requestId);
  }

  private async view(id: string): Promise<DataRequestView> {
    const r = (await one<{ id: string; kind: "export" | "delete"; status: string; created_at: Date; execute_after: Date | null; completed_at: Date | null; cancelled_at: Date | null; user_id: string; requested_by: string }>(
      this.db,
      "SELECT id, kind, status, created_at, execute_after, completed_at, cancelled_at, user_id, requested_by FROM data_requests WHERE id = $1",
      [id],
    ))!;
    return { id: r.id, kind: r.kind, status: r.status, requestedAt: r.created_at, executeAfter: r.execute_after, completedAt: r.completed_at, cancelledAt: r.cancelled_at, requestedBy: r.requested_by === r.user_id ? "self" : "parent" };
  }

  async list(actor: AuthUser, studentId?: string) {
    const subject = await this.subjectFor(actor, studentId);
    const rows = await all<{ id: string }>(this.db, "SELECT id FROM data_requests WHERE user_id = $1 ORDER BY created_at DESC LIMIT 20", [subject.id]);
    const out: DataRequestView[] = [];
    for (const r of rows) out.push(await this.view(r.id));
    return { requests: out };
  }

  /** The consents on record for the caller (read-only here; each is withdrawn from the screen it belongs to). */
  async consents(actor: AuthUser) {
    const rows = await all<{ purpose: string; granted_by_type: string; granted_at: Date; withdrawn_at: Date | null; version: string }>(
      this.db,
      `SELECT c.purpose, c.granted_by_type, c.granted_at, c.withdrawn_at, p.version FROM consents c JOIN policy_versions p ON p.id = c.policy_version_id WHERE c.student_id = $1 ORDER BY c.granted_at DESC`,
      [actor.id],
    );
    return { consents: rows.map((r) => ({ purpose: r.purpose, grantedBy: r.granted_by_type, grantedAt: r.granted_at, withdrawnAt: r.withdrawn_at, active: r.withdrawn_at === null, policyVersion: r.version })) };
  }

  // ------------------------------------------------------------ carrying out deletions

  /** Run often. Several instances are safe: a request is claimed before it is carried out. */
  async runDue(): Promise<{ deleted: number }> {
    const now = this.clock.now();
    let deleted = 0;
    for (;;) {
      const claimed = await one<{ id: string; user_id: string }>(
        this.db,
        `UPDATE data_requests SET status = 'processing' WHERE id = (
           SELECT id FROM data_requests WHERE kind = 'delete' AND status = 'open' AND execute_after <= $1 ORDER BY execute_after, id LIMIT 1 FOR UPDATE SKIP LOCKED
         ) RETURNING id, user_id`,
        [now],
      );
      if (!claimed) return { deleted };
      try {
        await this.erase(claimed.user_id);
        await this.db.query("UPDATE data_requests SET status = 'done', completed_at = $2 WHERE id = $1", [claimed.id, this.clock.now()]);
        deleted++;
      } catch (e) {
        // put it back so the next run tries again; never leave a request stuck half-way
        await this.db.query("UPDATE data_requests SET status = 'open' WHERE id = $1", [claimed.id]);
        this.log.error(`deletion ${claimed.id} failed: ${(e as Error).message}`);
        return { deleted };
      }
    }
  }

  /** Removes personal content and anonymises the account row. All or nothing. */
  async erase(userId: string): Promise<void> {
    const now = this.clock.now();
    await this.db.tx(async (tx) => {
      // sign-in ends first: nothing can be refreshed while the rest is removed
      await tx.query("DELETE FROM refresh_tokens WHERE user_id = $1", [userId]);
      await tx.query("DELETE FROM otp_challenges WHERE subject_user_id = $1", [userId]);
      // the slip pictures go with their submissions (cascade); do the dependants of other deletes first
      for (const h of PERSONAL_DATA_HOLDINGS) if (h.erase === "delete") await tx.query(`DELETE FROM ${h.table} WHERE ${h.column} = $1`, [userId]);
      // consents stay as evidence but are closed
      await tx.query("UPDATE consents SET withdrawn_at = $2 WHERE student_id = $1 AND withdrawn_at IS NULL", [userId, now]);
      // error reports keep helping the content team, but the free text and the link to the person go
      await tx.query("UPDATE question_reports SET detail = NULL, reporter_id = NULL WHERE reporter_id = $1", [userId]);
      await tx.query(
        `UPDATE users SET phone = NULL, email = $2, password_hash = NULL, nickname = $3, real_name = NULL, date_of_birth = NULL, status = 'deleted',
                deleted_at = $4, last_seen_at = NULL, updated_at = $4 WHERE id = $1`,
        [userId, `deleted-${userId}@deleted.invalid`, `gone-${userId.slice(0, 8)}`, now],
      );
    });
  }

  /** For the admin screen: what is open or overdue. Counts and ids only. */
  async queue(actor: AuthUser) {
    void actor;
    const now = this.clock.now();
    const rows = await all<{ id: string; kind: string; status: string; created_at: Date; due_by: Date; execute_after: Date | null }>(
      this.db,
      "SELECT id, kind, status, created_at, due_by, execute_after FROM data_requests WHERE status IN ('open','processing') ORDER BY due_by LIMIT 200",
    );
    return { requests: rows.map((r) => ({ id: r.id, kind: r.kind, status: r.status, requestedAt: r.created_at, dueBy: r.due_by, executeAfter: r.execute_after, overdue: r.due_by < now })) };
  }
}
