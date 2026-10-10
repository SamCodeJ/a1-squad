import { Inject, Injectable } from "@nestjs/common";
import { randomBytes } from "node:crypto";
import { ageOn } from "@a1/core";
import { DB, Db, all, one } from "../../db/db";
import { AuthUser, hasRole, schoolIdsFor, userCan } from "../../common/auth";
import { AuditService } from "../../common/audit.service";
import { badRequest, conflict, forbidden, isUniqueViolation, notFound } from "../../common/errors";
import { CLOCK, Clock, normalisePhone } from "../../common/platform";

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const code = (n: number) => Array.from(randomBytes(n), (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");

@Injectable()
export class ParentService {
  constructor(@Inject(DB) private db: Db, @Inject(CLOCK) private clock: Clock) {}

  /** Student creates a code to show a parent. Valid 7 days, two uses (two guardians). */
  async createInvite(student: AuthUser) {
    const expires = new Date(this.clock.now().getTime() + 7 * 86_400_000);
    const c = code(8);
    await this.db.query("INSERT INTO invite_codes (code, kind, owner_id, max_uses, expires_at) VALUES ($1,'parent_link',$2,2,$3)", [c, student.id, expires]);
    return { code: c, expiresAt: expires };
  }

  async linkByCode(parent: AuthUser, inviteCode: string) {
    return this.db.tx(async (tx) => {
      const inv = await one<{ id: string; owner_id: string; max_uses: number | null; uses: number; expires_at: Date | null }>(
        tx,
        "SELECT id, owner_id, max_uses, uses, expires_at FROM invite_codes WHERE code = $1 AND kind = 'parent_link' FOR UPDATE",
        [inviteCode.trim().toUpperCase()],
      );
      const now = this.clock.now();
      if (!inv || (inv.expires_at && inv.expires_at <= now) || (inv.max_uses !== null && inv.uses >= inv.max_uses)) return badRequest("code_invalid", "That code is not valid any more. Ask your child for a new one.");
      if (inv.owner_id === parent.id) return badRequest("code_invalid", "That code is not valid.");
      const existing = await one(tx, "SELECT 1 FROM parent_links WHERE parent_id = $1 AND student_id = $2 AND status = 'active'", [parent.id, inv.owner_id]);
      if (!existing) {
        await tx.query(
          `INSERT INTO parent_links (parent_id, student_id, status, method) VALUES ($1,$2,'active','invite_code')
           ON CONFLICT (parent_id, student_id) DO UPDATE SET status = 'active'`,
          [parent.id, inv.owner_id],
        );
        await tx.query("UPDATE invite_codes SET uses = uses + 1 WHERE id = $1", [inv.id]);
      }
      const s = await one<{ nickname: string }>(tx, "SELECT nickname FROM users WHERE id = $1", [inv.owner_id]);
      return { studentId: inv.owner_id, studentNickname: s!.nickname };
    });
  }

  async listChildren(parent: AuthUser) {
    const rows = await all<{ student_id: string; nickname: string; status: string; date_of_birth: Date | null; method: string; reports: boolean }>(
      this.db,
      `SELECT pl.student_id, u.nickname, u.status, u.date_of_birth, pl.method,
              EXISTS (SELECT 1 FROM consents c WHERE c.student_id = u.id AND c.purpose = 'parent_reports' AND c.withdrawn_at IS NULL) AS reports
       FROM parent_links pl JOIN users u ON u.id = pl.student_id
       WHERE pl.parent_id = $1 AND pl.status = 'active' ORDER BY u.nickname`,
      [parent.id],
    );
    const now = this.clock.now();
    return rows.map((r) => ({
      studentId: r.student_id,
      nickname: r.nickname,
      status: r.status,
      age: r.date_of_birth ? ageOn(r.date_of_birth, now) : null,
      linkedBy: r.method,
      parentReportsAllowed: r.reports,
      needsConsent: r.status === "pending_consent",
    }));
  }
}

@Injectable()
export class SchoolService {
  constructor(@Inject(DB) private db: Db, @Inject(AuditService) private audit: AuditService) {}

  /** Public search for onboarding. Only active, listed schools; never exposes contacts. */
  async search(q: string, limit = 20) {
    const term = q.trim();
    if (term.length < 2) return [];
    return all<{ id: string; name: string; state: string | null; lga: string | null }>(
      this.db,
      `SELECT id, name, state, lga FROM schools WHERE status = 'active' AND listed AND name ILIKE $1 ORDER BY name LIMIT $2`,
      ["%" + term.replace(/[%_\\]/g, "\\$&") + "%", Math.min(limit, 50)],
    );
  }

  /** Public "talk to us" form from a school. Becomes a school/licence in the admin CMS. */
  async requestLicence(input: { schoolName: string; contactName: string; phone?: string; email?: string; estimatedStudents?: number }) {
    const phone = input.phone ? normalisePhone(input.phone) : null;
    if (input.phone && !phone) return badRequest("phone_invalid", "Enter a valid Nigerian phone number.");
    if (!phone && !input.email) return badRequest("contact_required", "Add a phone number or an email so we can reach you.");
    const row = await one<{ id: string }>(
      this.db,
      "INSERT INTO school_licence_requests (school_name, contact_name, contact_phone, contact_email, estimated_students) VALUES ($1,$2,$3,$4,$5) RETURNING id",
      [input.schoolName.trim(), input.contactName.trim(), phone, input.email?.trim().toLowerCase() ?? null, input.estimatedStudents ?? null],
    );
    return { requestId: row!.id };
  }

  // ----- platform admin

  async create(actor: AuthUser, input: { name: string; state?: string; lga?: string; listed?: boolean }, ip?: string) {
    if (!userCan(actor, "admin:schools:manage")) return forbidden();
    return this.db.tx(async (tx) => {
      const row = await one<{ id: string }>(tx, "INSERT INTO schools (name, state, lga, listed, status) VALUES ($1,$2,$3,$4,'active') RETURNING id", [
        input.name.trim(),
        input.state ?? null,
        input.lga ?? null,
        input.listed ?? true,
      ]);
      await this.audit.record(actor, "admin:schools:manage", { type: "school", id: row!.id }, { after: input }, ip, tx);
      return { id: row!.id };
    });
  }

  /**
   * School admins are created by us, not self-registered. They have no password:
   * they log in with an SMS code (or use "forgot password" for email accounts).
   */
  async createSchoolAdmin(actor: AuthUser, schoolId: string, input: { nickname: string; phone?: string; email?: string; realName?: string }, ip?: string) {
    if (!userCan(actor, "admin:schools:manage")) return forbidden();
    const phone = input.phone ? normalisePhone(input.phone) : null;
    if (input.phone && !phone) return badRequest("phone_invalid");
    if (!phone && !input.email) return badRequest("contact_required");
    const school = await one(this.db, "SELECT 1 FROM schools WHERE id = $1", [schoolId]);
    if (!school) return notFound("school_not_found");
    return this.db.tx(async (tx) => {
      let id: string;
      try {
        id = (await one<{ id: string }>(tx, "INSERT INTO users (phone, email, nickname, real_name, status) VALUES ($1,$2,$3,$4,'active') RETURNING id", [
          phone,
          input.email?.trim().toLowerCase() ?? null,
          input.nickname.trim(),
          input.realName ?? null,
        ]))!.id;
      } catch (e) {
        if (isUniqueViolation(e)) return conflict("already_exists", "That phone, email or nickname is already in use.");
        throw e;
      }
      await tx.query("INSERT INTO user_roles (user_id, role, school_id, verified_at, verified_by) VALUES ($1,'school_admin',$2,now(),$3)", [id, schoolId, actor.id]);
      await this.audit.record(actor, "admin:schools:manage", { type: "user", id }, { after: { role: "school_admin", schoolId, nickname: input.nickname } }, ip, tx);
      return { id };
    });
  }

  // ----- teacher verification (school admin of that school, or platform admin)

  private canVerifyFor(actor: AuthUser, schoolId: string) {
    return (hasRole(actor, "school_admin") && schoolIdsFor(actor, "school_admin").includes(schoolId)) || hasRole(actor, "platform_admin");
  }

  async pendingTeachers(actor: AuthUser, schoolId: string) {
    if (!this.canVerifyFor(actor, schoolId)) return forbidden();
    return all<{ user_id: string; nickname: string; real_name: string | null; created_at: Date }>(
      this.db,
      `SELECT tv.user_id, u.nickname, u.real_name, tv.created_at FROM teacher_verifications tv JOIN users u ON u.id = tv.user_id
       WHERE tv.school_id = $1 AND tv.status = 'pending' ORDER BY tv.created_at`,
      [schoolId],
    );
  }

  async decideTeacher(actor: AuthUser, schoolId: string, teacherUserId: string, approve: boolean, note?: string, ip?: string) {
    if (!this.canVerifyFor(actor, schoolId)) return forbidden();
    return this.db.tx(async (tx) => {
      const v = await one<{ id: string; status: string }>(tx, "SELECT id, status FROM teacher_verifications WHERE user_id = $1 AND school_id = $2 FOR UPDATE", [teacherUserId, schoolId]);
      if (!v) return notFound("verification_not_found");
      if (v.status !== "pending") return conflict("already_decided", "This teacher was already reviewed.");
      await tx.query("UPDATE teacher_verifications SET status = $2, decided_by = $3, decided_at = now(), note = $4 WHERE id = $1", [v.id, approve ? "verified" : "rejected", actor.id, note ?? null]);
      if (approve) await tx.query("UPDATE user_roles SET verified_at = now(), verified_by = $3 WHERE user_id = $1 AND role = 'teacher' AND school_id = $2", [teacherUserId, schoolId, actor.id]);
      await this.audit.record(actor, "school:teachers:verify", { type: "teacher_verification", id: v.id }, { after: { teacherUserId, schoolId, approve } }, ip, tx);
      return { status: approve ? "verified" : "rejected" };
    });
  }

  async listAll(actor: AuthUser) {
    if (!userCan(actor, "admin:schools:manage")) return forbidden();
    return all<{ id: string; name: string; state: string | null; lga: string | null; listed: boolean; status: string; created_at: Date }>(
      this.db,
      "SELECT id, name, state, lga, listed, status, created_at FROM schools ORDER BY name",
    );
  }

  async listLicenceRequests(actor: AuthUser) {
    if (!userCan(actor, "admin:schools:manage")) return forbidden();
    return all<{ id: string; school_name: string; contact_name: string; contact_phone: string | null; contact_email: string | null; estimated_students: number | null; status: string; created_at: Date }>(
      this.db,
      "SELECT id, school_name, contact_name, contact_phone, contact_email, estimated_students, status, created_at FROM school_licence_requests ORDER BY created_at DESC LIMIT 200",
    );
  }
}

/** Search and force-sign-out for support (R1.13). Refunds and grants live on the billing admin. */
@Injectable()
export class SupportService {
  constructor(
    @Inject(DB) private db: Db,
    @Inject(AuditService) private audit: AuditService,
  ) {}

  async search(actor: AuthUser, q: string) {
    if (!userCan(actor, "admin:users:support")) return forbidden();
    const term = q.trim();
    if (term.length < 2) return [];
    const phone = normalisePhone(term);
    const like = "%" + term.replace(/[%_\\]/g, "\\$&") + "%";
    const rows = await all<{ id: string; nickname: string; phone: string | null; email: string | null; status: string; created_at: Date }>(
      this.db,
      `SELECT id, nickname, phone, email, status, created_at FROM users
       WHERE deleted_at IS NULL AND (
         nickname ILIKE $1 OR coalesce(email,'') ILIKE $1 OR id::text = $2
         ${phone ? "OR phone = $3" : ""}
       )
       ORDER BY created_at DESC LIMIT 30`,
      phone ? [like, term, phone] : [like, term],
    );
    const roles = await all<{ user_id: string; role: string; school_id: string | null; verified_at: Date | null }>(
      this.db,
      `SELECT user_id, role, school_id, verified_at FROM user_roles WHERE user_id = ANY($1::uuid[])`,
      [rows.map((r) => r.id)],
    );
    return rows.map((r) => ({
      id: r.id,
      nickname: r.nickname,
      status: r.status,
      phone: r.phone ? maskContact(r.phone) : null,
      email: r.email ? maskContact(r.email) : null,
      createdAt: r.created_at,
      roles: roles.filter((x) => x.user_id === r.id).map((x) => ({ role: x.role, schoolId: x.school_id, verified: !!x.verified_at })),
    }));
  }

  async revokeSessions(actor: AuthUser, userId: string, reason: string, ip?: string) {
    if (!userCan(actor, "admin:users:support")) return forbidden();
    const user = await one<{ id: string }>(this.db, "SELECT id FROM users WHERE id = $1 AND deleted_at IS NULL", [userId]);
    if (!user) return notFound("user_not_found");
    const closed = await this.db.query("UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL RETURNING 1 AS x", [userId]);
    await this.audit.record(actor, "admin:users:support", { type: "user", id: userId }, { after: { revokedSessions: true, reason } }, ip);
    return { ok: true, sessionsClosed: closed.rows.length };
  }
}

function maskContact(value: string): string {
  if (value.includes("@")) {
    const [name, domain] = value.split("@");
    return (name?.[0] ?? "*") + "***@" + (domain ?? "");
  }
  return value.length < 8 ? "***" : value.slice(0, 7) + "***" + value.slice(-4);
}
