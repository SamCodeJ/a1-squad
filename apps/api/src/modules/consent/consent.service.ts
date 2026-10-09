import { AnalyticsService } from "../analytics/analytics.service";
import { Inject, Injectable } from "@nestjs/common";
import { randomBytes, randomUUID } from "node:crypto";
import { isMinor } from "@a1/core";
import { DB, Db, one } from "../../db/db";
import { AuthUser, TokenService } from "../../common/auth";
import { badRequest, fail, forbidden, notFound } from "../../common/errors";
import { AppConfig, CLOCK, CONFIG, Clock, maskPhone, normalisePhone } from "../../common/platform";
import { AuthService } from "../auth/auth.service";
import { OtpService } from "../auth/otp.service";

const REQUEST_TTL_MS = 72 * 3_600_000;

interface RequestRow {
  id: string;
  student_id: string;
  parent_phone: string;
  otp_id: string;
  status: "pending" | "confirmed" | "expired" | "cancelled";
  expires_at: Date;
}

/**
 * Parent/guardian consent for under-18 students (NDPA).
 * Until a parent confirms, the account stays `pending_consent`: the student can
 * do the diagnostic and see a summary; nothing is shared or ranked.
 */
@Injectable()
export class ConsentService {
  constructor(
    @Inject(DB) private db: Db,
    @Inject(CONFIG) private cfg: AppConfig,
    @Inject(CLOCK) private clock: Clock,
    @Inject(OtpService) private otp: OtpService,
    @Inject(AuthService) private auth: AuthService,
    @Inject(TokenService) private tokens: TokenService,
    @Inject(AnalyticsService) private analytics: AnalyticsService,
  ) {}

  private message(studentNick: string, requestId: string) {
    return (code: string) =>
      `A1 Squad: ${studentNick} is a student asking for your OK to use A1 Squad exam practice. Your code is ${code}. ` +
      `Read what you are agreeing to and confirm here: ${this.cfg.PUBLIC_WEB_URL}/consent/${requestId}`;
  }

  /** The student asks; the SMS goes only to the parent's phone. */
  async request(student: AuthUser, parentPhoneInput: string, ip?: string): Promise<{ requestId: string; expiresAt: Date }> {
    if (student.status !== "pending_consent") return badRequest("consent_not_needed", "Your account does not need parent consent right now.");
    const parentPhone = normalisePhone(parentPhoneInput);
    if (!parentPhone) return badRequest("phone_invalid", "Enter your parent or guardian's Nigerian mobile number.");
    const own = await one<{ phone: string | null }>(this.db, "SELECT phone FROM users WHERE id = $1", [student.id]);
    if (own?.phone === parentPhone) return badRequest("parent_phone_same", "Please use your parent or guardian's number, not your own.");

    const requestId = randomUUID();
    const expiresAt = new Date(this.clock.now().getTime() + REQUEST_TTL_MS);
    await this.db.tx(async (tx) => {
      await tx.query("UPDATE consent_requests SET status = 'cancelled' WHERE student_id = $1 AND status = 'pending'", [student.id]);
      const { id: otpId } = await this.otp.send(parentPhone, "parent_consent", { subjectUserId: student.id, ip, message: this.message(student.nickname, requestId), db: tx });
      await tx.query("INSERT INTO consent_requests (id, student_id, parent_phone, otp_id, expires_at) VALUES ($1,$2,$3,$4,$5)", [requestId, student.id, parentPhone, otpId, expiresAt]);
    });
    return { requestId, expiresAt };
  }

  private async pending(requestId: string): Promise<RequestRow> {
    const r = await one<RequestRow>(this.db, "SELECT id, student_id, parent_phone, otp_id, status, expires_at FROM consent_requests WHERE id = $1", [requestId]);
    if (!r) return notFound("consent_request_not_found");
    if (r.status !== "pending" || r.expires_at <= this.clock.now()) return fail(410, "consent_request_closed", "This request is no longer open. Ask the student to send a new one.");
    return r;
  }

  /** What the parent sees before agreeing: the student's nickname and the plain-language terms. No other personal data. */
  async publicInfo(requestId: string) {
    const r = await this.pending(requestId);
    const s = await one<{ nickname: string }>(this.db, "SELECT nickname FROM users WHERE id = $1", [r.student_id]);
    return {
      requestId,
      studentNickname: s!.nickname,
      parentPhoneMasked: maskPhone(r.parent_phone),
      expiresAt: r.expires_at,
      willCollect: ["Nickname, date of birth and class level", "Practice answers and mock exam results", "Device and app usage needed to run the service"],
      sharedWith: ["You, as parent or guardian (if you agree below)", "A school or teacher only if you separately agree to that"],
      notes: ["No ads, no selling of data, no location tracking, no private chat.", "You can withdraw consent or ask us to delete the account at any time."],
    };
  }

  /** New code for an open request (codes last 5 minutes; the request stays open for 3 days). */
  async resend(requestId: string, ip?: string): Promise<{ sent: true }> {
    const r = await this.pending(requestId);
    const s = await one<{ nickname: string }>(this.db, "SELECT nickname FROM users WHERE id = $1", [r.student_id]);
    await this.db.tx(async (tx) => {
      const { id } = await this.otp.send(r.parent_phone, "parent_consent", { subjectUserId: r.student_id, ip, message: this.message(s!.nickname, r.id), db: tx });
      await tx.query("UPDATE consent_requests SET otp_id = $2 WHERE id = $1", [r.id, id]);
    });
    return { sent: true };
  }

  /** The parent enters the code received on THEIR phone. Creates (or reuses) their parent account and links the child. */
  async confirm(requestId: string, code: string, opts: { agree: boolean; allowParentReports: boolean }) {
    if (!opts.agree) return badRequest("agreement_required", "Please tick the box to agree.");
    const r = await this.pending(requestId);
    await this.otp.verify(r.parent_phone, "parent_consent", code, { challengeId: r.otp_id });

    const student = await one<{ id: string; date_of_birth: Date | null; status: string }>(this.db, "SELECT id, date_of_birth, status FROM users WHERE id = $1 AND deleted_at IS NULL", [r.student_id]);
    if (!student) return notFound("student_not_found");
    const privacyId = await this.auth.currentPolicyVersionId("privacy");
    const now = this.clock.now();

    const parentId = await this.db.tx(async (tx) => {
      let parent = await one<{ id: string; date_of_birth: Date | null }>(tx, "SELECT id, date_of_birth FROM users WHERE phone = $1 AND deleted_at IS NULL", [r.parent_phone]);
      if (parent?.date_of_birth && isMinor(parent.date_of_birth, now)) return badRequest("parent_must_be_adult", "A parent or guardian must be an adult. Please ask one to confirm.");
      if (parent?.id === student.id) return badRequest("parent_phone_same", "Consent cannot come from the student's own account.");
      if (!parent) {
        const nick = "Parent" + (randomBytes(4).readUInt32BE(0) % 1_000_000);
        parent = (await one<{ id: string; date_of_birth: Date | null }>(
          tx,
          "INSERT INTO users (phone, nickname, status) VALUES ($1,$2,'active') RETURNING id, date_of_birth",
          [r.parent_phone, nick],
        ))!;
      }
      await tx.query(
        `INSERT INTO user_roles (user_id, role, verified_at) VALUES ($1,'parent',now())
         ON CONFLICT (user_id, role, COALESCE(school_id, '00000000-0000-0000-0000-000000000000')) DO NOTHING`,
        [parent.id],
      );
      await tx.query(
        `INSERT INTO parent_links (parent_id, student_id, status, method) VALUES ($1,$2,'active','consent_otp')
         ON CONFLICT (parent_id, student_id) DO UPDATE SET status = 'active'`,
        [parent.id, student.id],
      );
      const evidence = JSON.stringify({ parent_phone: maskPhone(r.parent_phone), otp_challenge_id: r.otp_id, consent_request_id: r.id });
      const consent = await one<{ id: string }>(
        tx,
        `INSERT INTO consents (student_id, purpose, granted_by_type, granted_by_user_id, method, policy_version_id, evidence, granted_at)
         VALUES ($1,'account_processing','parent',$2,'otp_sms',$3,$4::jsonb,$5) RETURNING id`,
        [student.id, parent.id, privacyId, evidence, this.clock.now()],
      );
      if (opts.allowParentReports) {
        await tx.query(
          `INSERT INTO consents (student_id, purpose, granted_by_type, granted_by_user_id, method, policy_version_id, evidence, granted_at)
           VALUES ($1,'parent_reports','parent',$2,'otp_sms',$3,$4::jsonb,$5)`,
          [student.id, parent.id, privacyId, evidence, this.clock.now()],
        );
      }
      await tx.query("UPDATE users SET status = 'active', updated_at = now() WHERE id = $1 AND status = 'pending_consent'", [student.id]);
      await tx.query("UPDATE consent_requests SET status = 'confirmed', confirmed_at = now(), consent_id = $2 WHERE id = $1", [r.id, consent!.id]);
      return parent.id;
    });
    await this.analytics.track("consent", student.id, { purpose: "account_processing", by: "parent", parentReports: opts.allowParentReports });
    return { parentSession: await this.tokens.issue(parentId), studentLinked: true };
  }

  private async activeLink(parent: AuthUser, studentId: string) {
    const link = await one<{ id: string }>(this.db, "SELECT id FROM parent_links WHERE parent_id = $1 AND student_id = $2 AND status = 'active'", [parent.id, studentId]);
    if (!link) return forbidden("You are not linked to this student.");
    return link;
  }

  /** A linked parent (linked by invite code) can also give consent inside the app. */
  async grantInApp(parent: AuthUser, studentId: string, allowParentReports: boolean) {
    const link = await this.activeLink(parent, studentId);
    const privacyId = await this.auth.currentPolicyVersionId("privacy");
    await this.db.tx(async (tx) => {
      const evidence = JSON.stringify({ parent_link_id: link.id });
      const have = await one(tx, "SELECT 1 FROM consents WHERE student_id = $1 AND purpose = 'account_processing' AND withdrawn_at IS NULL AND granted_by_type <> 'self'", [studentId]);
      if (!have) {
        await tx.query(
          `INSERT INTO consents (student_id, purpose, granted_by_type, granted_by_user_id, method, policy_version_id, evidence, granted_at)
           VALUES ($1,'account_processing','parent',$2,'in_app_parent_account',$3,$4::jsonb,$5)`,
          [studentId, parent.id, privacyId, evidence, this.clock.now()],
        );
      }
      if (allowParentReports) {
        const has = await one(tx, "SELECT 1 FROM consents WHERE student_id = $1 AND purpose = 'parent_reports' AND withdrawn_at IS NULL", [studentId]);
        if (!has) {
          await tx.query(
            `INSERT INTO consents (student_id, purpose, granted_by_type, granted_by_user_id, method, policy_version_id, evidence, granted_at)
             VALUES ($1,'parent_reports','parent',$2,'in_app_parent_account',$3,$4::jsonb,$5)`,
            [studentId, parent.id, privacyId, evidence, this.clock.now()],
          );
        }
      }
      await tx.query("UPDATE users SET status = 'active', updated_at = now() WHERE id = $1 AND status = 'pending_consent'", [studentId]);
    });
    await this.analytics.track("consent", studentId, { purpose: "account_processing", by: "parent", parentReports: allowParentReports });
    return { ok: true };
  }

  /** Withdraw: a minor whose only valid consent is withdrawn goes back to `pending_consent`. */
  async withdraw(parent: AuthUser, studentId: string, purpose: "account_processing" | "parent_reports" | "school_data_sharing" | "marketing") {
    await this.activeLink(parent, studentId);
    await this.db.tx(async (tx) => {
      // a guardian can always stop their child's data going to a school, even if the school gave that consent itself
      await tx.query("UPDATE consents SET withdrawn_at = $4 WHERE student_id = $1 AND purpose = $2 AND (granted_by_user_id = $3 OR $2 = 'school_data_sharing') AND withdrawn_at IS NULL", [studentId, purpose, parent.id, this.clock.now()]);
      if (purpose === "account_processing") {
        const student = await one<{ date_of_birth: Date | null }>(tx, "SELECT date_of_birth FROM users WHERE id = $1", [studentId]);
        const stillValid = await one(tx, "SELECT 1 FROM consents WHERE student_id = $1 AND purpose = 'account_processing' AND withdrawn_at IS NULL AND granted_by_type <> 'self'", [studentId]);
        if (!stillValid && student?.date_of_birth && isMinor(student.date_of_birth, this.clock.now())) {
          await tx.query("UPDATE users SET status = 'pending_consent', updated_at = now() WHERE id = $1 AND status = 'active'", [studentId]);
        }
      }
    });
    return { ok: true };
  }
}
