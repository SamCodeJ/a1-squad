import { Inject, Injectable } from "@nestjs/common";
import { ExamId, isMinor, lagosDay } from "@a1/core";
import { DB, Db, all, one } from "../../db/db";
import { AuthUser, schoolIdsFor } from "../../common/auth";
import { AuditService } from "../../common/audit.service";
import { CLOCK, Clock, normalisePhone } from "../../common/platform";
import { badRequest, conflict, forbidden, notFound } from "../../common/errors";
import { AuthService } from "../auth/auth.service";
import { dayString } from "../billing/pass.service";
import { ClassService } from "./class.service";
import { renderSchoolReportPdf } from "./school-report-pdf";
import { SharingService } from "./sharing.service";

export type SeatSkip = "not_found" | "not_at_school" | "account_not_active" | "already_seated" | "seat_elsewhere" | "no_seats_left" | "consent_required";

const MAX_CSV_BYTES = 500_000;
const MAX_CSV_ROWS = 2000;
const GRADED = new Set(["WASSCE", "NECO"]);
const EXAMS = new Set(["UTME", "WASSCE", "NECO", "POST_UTME"]);

/** Parse CSV text: commas, optional double quotes, CRLF or LF. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const src = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(cell);
      cell = "";
      if (row.some((c) => c.trim() !== "")) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== "")) rows.push(row);
  return rows;
}

/** The school admin's view (R1.9): every class, seats, who is at risk, the termly PDF, and uploading real results. */
@Injectable()
export class SchoolDashboardService {
  constructor(
    @Inject(DB) private db: Db,
    @Inject(CLOCK) private clock: Clock,
    @Inject(AuditService) private audit: AuditService,
    @Inject(AuthService) private auth: AuthService,
    @Inject(ClassService) private classes: ClassService,
    @Inject(SharingService) private sharing: SharingService,
  ) {}

  /** The school this admin acts for. An admin of more than one must say which. */
  private schoolOf(user: AuthUser, wanted?: string): string {
    const mine = schoolIdsFor(user, "school_admin");
    if (wanted) {
      if (!mine.includes(wanted)) return forbidden("That is not your school.");
      return wanted;
    }
    if (mine.length === 1) return mine[0]!;
    return badRequest("school_required", "Choose which school you mean.");
  }

  private async currentLicence(schoolId: string, db: Db = this.db) {
    return one<{ id: string; seats_purchased: number; period_end: Date; used: string }>(
      db,
      `SELECT l.id, l.seats_purchased, l.period_end, (SELECT count(*) FROM licence_seats ls WHERE ls.licence_id = l.id AND ls.released_at IS NULL) AS used
       FROM school_licences l WHERE l.school_id = $1 AND l.status = 'active' AND l.period_end >= $2::date ORDER BY l.period_end DESC LIMIT 1`,
      [schoolId, lagosDay(this.clock.now())],
    );
  }

  // ------------------------------------------------------------ at a glance

  async overview(user: AuthUser, schoolIdInput?: string) {
    const schoolId = this.schoolOf(user, schoolIdInput);
    const school = await one<{ name: string }>(this.db, "SELECT name FROM schools WHERE id = $1", [schoolId]);
    const licence = await this.currentLicence(schoolId);
    const classRows = await all<{ id: string; name: string; exam: ExamId; teacher: string }>(
      this.db,
      `SELECT c.id, c.name, e.code AS exam, t.nickname AS teacher FROM classes c JOIN exams e ON e.id = c.exam_id JOIN users t ON t.id = c.teacher_id
       WHERE c.school_id = $1 AND c.archived_at IS NULL ORDER BY c.name`,
      [schoolId],
    );
    const classes = [];
    const atRisk: { studentId: string; nickname: string; class: string }[] = [];
    for (const c of classRows) {
      const o = await this.classes.overview(user, c.id);
      classes.push({ id: c.id, name: c.name, exam: c.exam, teacher: c.teacher, members: o.members, resultsShared: o.resultsShared, averagePredicted: o.averagePredicted, atRisk: o.byRisk.high_risk.length, inactive: o.inactive.length });
      for (const s of o.byRisk.high_risk) atRisk.push({ studentId: s.id, nickname: s.nickname, class: c.name });
    }
    return {
      school: { id: schoolId, name: school!.name },
      beta: true,
      seats: licence ? { purchased: licence.seats_purchased, used: Number(licence.used), free: licence.seats_purchased - Number(licence.used), licenceEnds: dayString(licence.period_end) } : null,
      classes,
      atRiskStudents: atRisk,
      note: "Only students who share their results with the school are counted.",
    };
  }

  // ------------------------------------------------------------ seats

  async seats(user: AuthUser, schoolIdInput?: string) {
    const schoolId = this.schoolOf(user, schoolIdInput);
    const licence = await this.currentLicence(schoolId);
    const seated = await all<{ student_id: string; nickname: string; assigned_at: Date }>(
      this.db,
      `SELECT ls.student_id, u.nickname, ls.assigned_at FROM licence_seats ls JOIN school_licences l ON l.id = ls.licence_id AND l.school_id = $1
       JOIN users u ON u.id = ls.student_id WHERE ls.released_at IS NULL ORDER BY u.nickname`,
      [schoolId],
    );
    const shared = await this.sharing.sharedWithSchool(schoolId, seated.map((s) => s.student_id));
    const unseated = await all<{ student_id: string; nickname: string; classes: string[] }>(
      this.db,
      `SELECT u.id AS student_id, u.nickname, array_agg(DISTINCT c.name) AS classes
       FROM class_members m JOIN classes c ON c.id = m.class_id AND c.school_id = $1 AND c.archived_at IS NULL JOIN users u ON u.id = m.student_id
       WHERE m.left_at IS NULL AND NOT EXISTS (SELECT 1 FROM licence_seats ls WHERE ls.student_id = u.id AND ls.released_at IS NULL)
       GROUP BY u.id, u.nickname ORDER BY u.nickname`,
      [schoolId],
    );
    return {
      licence: licence ? { purchased: licence.seats_purchased, used: Number(licence.used), licenceEnds: dayString(licence.period_end) } : null,
      seats: seated.map((s) => ({ studentId: s.student_id, nickname: s.nickname, assignedAt: s.assigned_at, resultsShared: shared.has(s.student_id) })),
      waiting: unseated.map((s) => ({ studentId: s.student_id, nickname: s.nickname, classes: s.classes })),
    };
  }

  /**
   * Give licence seats to students of this school. A seat is only useful with consent to share results, so each student
   * needs it first: an adult agrees themselves, a child's parent or guardian agrees, or (for children only) the school
   * states that it already holds the guardians' signed consent. That statement is recorded and audited.
   */
  async assignSeats(user: AuthUser, input: { studentIds: string[]; guardianConsentOnFile?: boolean; schoolId?: string }, ip?: string) {
    const schoolId = this.schoolOf(user, input.schoolId);
    const licence = await this.currentLicence(schoolId);
    if (!licence) return conflict("no_active_licence", "Your school does not have an active licence. Contact us to start one.");
    const resultsPolicy = await this.auth.currentPolicyVersionId("results_sharing");
    const now = this.clock.now();

    return this.db.tx(async (tx) => {
      let used = Number((await one<{ n: string }>(tx, "SELECT count(*)::text AS n FROM licence_seats WHERE licence_id = $1 AND released_at IS NULL", [licence.id]))!.n);
      const assigned: string[] = [];
      const skipped: { studentId: string; reason: SeatSkip }[] = [];
      for (const studentId of [...new Set(input.studentIds)]) {
        const u = await one<{ id: string; status: string; date_of_birth: Date | null; school_id: string | null }>(
          tx,
          `SELECT u.id, u.status, u.date_of_birth, sp.school_id FROM users u JOIN student_profiles sp ON sp.user_id = u.id WHERE u.id = $1 AND u.deleted_at IS NULL FOR UPDATE OF u`,
          [studentId],
        );
        const skip = (reason: SeatSkip) => skipped.push({ studentId, reason });
        if (!u) {
          skip("not_found");
          continue;
        }
        if (u.school_id !== schoolId) {
          skip("not_at_school");
          continue;
        }
        if (u.status !== "active") {
          skip("account_not_active");
          continue;
        }
        const have = await one<{ licence_id: string }>(tx, "SELECT licence_id FROM licence_seats WHERE student_id = $1 AND released_at IS NULL", [studentId]);
        if (have) {
          skip(have.licence_id === licence.id ? "already_seated" : "seat_elsewhere");
          continue;
        }
        if (used >= licence.seats_purchased) {
          skip("no_seats_left");
          continue;
        }
        const minor = u.date_of_birth === null || isMinor(u.date_of_birth, now);
        let consentId = await this.sharing.validConsentId(studentId, u.date_of_birth, tx);
        if (!consentId && minor && input.guardianConsentOnFile) {
          consentId = (
            await one<{ id: string }>(
              tx,
              `INSERT INTO consents (student_id, purpose, granted_by_type, granted_by_school_id, method, policy_version_id, evidence, granted_at)
               VALUES ($1,'school_data_sharing','school',$2,'school_bulk_agreement',$3,$4::jsonb,$5) RETURNING id`,
              [studentId, schoolId, resultsPolicy, JSON.stringify({ attested_by_user_id: user.id, statement: "school holds signed guardian consent" }), now],
            )
          )!.id;
        }
        if (!consentId) {
          skip("consent_required");
          continue;
        }
        await tx.query("INSERT INTO licence_seats (licence_id, student_id, consent_id, assigned_at) VALUES ($1,$2,$3,$4)", [licence.id, studentId, consentId, now]);
        used++;
        assigned.push(studentId);
      }
      await this.audit.record(user, "school:seats:assign", { type: "school_licence", id: licence.id }, { after: { assigned, skipped, guardianConsentOnFile: !!input.guardianConsentOnFile } }, ip, tx);
      return { assigned, skipped, seatsUsed: used, seatsPurchased: licence.seats_purchased };
    });
  }

  async releaseSeat(user: AuthUser, studentId: string, schoolIdInput?: string, ip?: string) {
    const schoolId = this.schoolOf(user, schoolIdInput);
    return this.db.tx(async (tx) => {
      const seat = await one<{ id: string; licence_id: string }>(
        tx,
        `SELECT ls.id, ls.licence_id FROM licence_seats ls JOIN school_licences l ON l.id = ls.licence_id AND l.school_id = $2
         WHERE ls.student_id = $1 AND ls.released_at IS NULL FOR UPDATE OF ls`,
        [studentId, schoolId],
      );
      if (!seat) return notFound("seat_not_found");
      await tx.query("UPDATE licence_seats SET released_at = $2 WHERE id = $1", [seat.id, this.clock.now()]);
      await this.audit.record(user, "school:seats:assign", { type: "licence_seat", id: seat.id }, { before: { studentId }, after: { released: true } }, ip, tx);
      return { released: true };
    });
  }

  // ------------------------------------------------------------ termly report

  async termReportPdf(user: AuthUser, schoolIdInput?: string) {
    const schoolId = this.schoolOf(user, schoolIdInput);
    const o = await this.overview(user, schoolId);
    const classes = [];
    for (const c of o.classes) {
      const d = await this.classes.overview(user, c.id);
      classes.push({
        name: c.name,
        exam: c.exam,
        members: d.members,
        shared: d.resultsShared,
        averageMid: d.averagePredicted?.mid ?? null,
        averageLow: d.averagePredicted?.low ?? null,
        averageHigh: d.averagePredicted?.high ?? null,
        highRisk: d.byRisk.high_risk.length,
        readyWithWork: d.byRisk.ready_with_work.length,
        ready: d.byRisk.ready.length,
        notEnoughData: d.byRisk.not_enough_data.length,
        weakestTopics: d.weakestTopics.map((w) => `${w.topic} (${w.wrongPercent}% wrong)`),
      });
    }
    const content = await renderSchoolReportPdf({ school: o.school.name, date: lagosDay(this.clock.now()), seatsUsed: o.seats?.used ?? 0, seatsPurchased: o.seats?.purchased ?? null, classes });
    return { content, filename: `a1-squad-term-report-${lagosDay(this.clock.now())}.pdf`, contentType: "application/pdf" };
  }

  // ------------------------------------------------------------ real results

  /**
   * Upload what students really scored. Columns: identifier (phone or email), exam, year, subject, result.
   * UTME/Post-UTME: result is a score (0-400 overall when subject is blank, 0-100 for a subject).
   * WASSCE/NECO: subject and a grade (A1 to F9). Only students who share results with this school are accepted.
   */
  async uploadResults(user: AuthUser, csv: string, schoolIdInput?: string, ip?: string) {
    const schoolId = this.schoolOf(user, schoolIdInput);
    if (Buffer.byteLength(csv) > MAX_CSV_BYTES) return badRequest("file_too_large", "That file is too big. Split it into smaller files.");
    const table = parseCsv(csv);
    if (table.length < 2) return badRequest("csv_empty", "The file needs a header row and at least one result.");
    const header = table[0]!.map((h) => h.trim().toLowerCase());
    const need = ["identifier", "exam", "year", "subject", "result"];
    const col = Object.fromEntries(need.map((n) => [n, header.indexOf(n)]));
    if (need.some((n) => col[n]! < 0)) return badRequest("csv_header", `The first row must be: ${need.join(", ")}.`);
    const body = table.slice(1);
    if (body.length > MAX_CSV_ROWS) return badRequest("too_many_rows", `Upload at most ${MAX_CSV_ROWS} rows at a time.`);

    const subjects = new Map((await all<{ code: string }>(this.db, "SELECT code FROM subjects")).map((s) => [s.code.toLowerCase(), s.code]));
    const exams = new Map((await all<{ id: string; code: string }>(this.db, "SELECT id, code FROM exams")).map((e) => [e.code, e.id]));
    const thisYear = Number(lagosDay(this.clock.now()).slice(0, 4));

    interface Parsed { line: number; studentId: string; examId: string; year: number; subject: string | null; score: number | null; grade: string | null }
    const skipped: { line: number; reason: string }[] = [];
    const candidates: (Omit<Parsed, "studentId"> & { identifier: string })[] = [];
    body.forEach((r, idx) => {
      const line = idx + 2;
      const cell = (n: string) => (r[col[n]!] ?? "").trim();
      const exam = cell("exam").toUpperCase().replace(/[- ]/g, "_");
      if (!EXAMS.has(exam)) return void skipped.push({ line, reason: "Unknown exam. Use UTME, WASSCE, NECO or POST_UTME." });
      const year = Number(cell("year"));
      if (!Number.isInteger(year) || year < thisYear - 3 || year > thisYear + 1) return void skipped.push({ line, reason: "The year is not valid." });
      const rawSubject = cell("subject");
      const subject = rawSubject ? subjects.get(rawSubject.toLowerCase()) ?? null : null;
      if (rawSubject && !subject) return void skipped.push({ line, reason: `Unknown subject "${rawSubject}".` });
      const result = cell("result").toUpperCase();
      let score: number | null = null;
      let grade: string | null = null;
      if (GRADED.has(exam)) {
        if (!subject) return void skipped.push({ line, reason: "A subject is needed for this exam." });
        if (!/^[A-F][1-9]$/.test(result)) return void skipped.push({ line, reason: "The grade must look like B3 or C6." });
        grade = result;
      } else {
        const n = Number(result);
        const max = subject ? 100 : 400;
        if (!/^\d{1,3}$/.test(result) || n > max) return void skipped.push({ line, reason: `The score must be a whole number from 0 to ${max}.` });
        score = n;
      }
      const identifier = cell("identifier");
      if (!identifier) return void skipped.push({ line, reason: "The identifier is empty." });
      candidates.push({ line, identifier, examId: exams.get(exam)!, year, subject, score, grade });
    });

    // match students by phone or email, then keep only those who share results with this school
    const rows: Parsed[] = [];
    for (const c of candidates) {
      const phone = normalisePhone(c.identifier);
      const u = phone
        ? await one<{ id: string }>(this.db, "SELECT id FROM users WHERE phone = $1 AND deleted_at IS NULL", [phone])
        : await one<{ id: string }>(this.db, "SELECT id FROM users WHERE lower(email) = lower($1) AND deleted_at IS NULL", [c.identifier]);
      const shared = u ? await this.sharing.sharedWithSchool(schoolId, [u.id]) : new Set<string>();
      // one answer for "no such student" and "not sharing", so this cannot be used to find out who has an account
      if (!u || !shared.has(u.id)) {
        skipped.push({ line: c.line, reason: "No student at your school who shares results matches this identifier." });
        continue;
      }
      rows.push({ ...c, studentId: u.id });
    }

    await this.db.tx(async (tx) => {
      for (const r of rows) {
        await tx.query(
          `INSERT INTO real_results (student_id, exam_id, exam_year, subject, score, grade, source, school_id, uploaded_by)
           VALUES ($1,$2,$3,$4,$5,$6,'school_upload',$7,$8)
           ON CONFLICT (student_id, exam_id, exam_year, coalesce(subject, ''), source) DO UPDATE SET score = EXCLUDED.score, grade = EXCLUDED.grade, uploaded_by = EXCLUDED.uploaded_by, created_at = now()`,
          [r.studentId, r.examId, r.year, r.subject, r.score, r.grade, schoolId, user.id],
        );
      }
      await this.audit.record(user, "school:results:upload", { type: "school", id: schoolId }, { after: { imported: rows.length, skipped: skipped.length } }, ip, tx);
    });
    return { imported: rows.length, skipped: skipped.sort((a, b) => a.line - b.line) };
  }
}
