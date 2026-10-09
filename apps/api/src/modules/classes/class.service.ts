import { Inject, Injectable } from "@nestjs/common";
import { ExamId } from "@a1/core";
import { randomBytes } from "node:crypto";
import { DB, Db, all, one } from "../../db/db";
import { AuthUser, schoolIdsFor } from "../../common/auth";
import { CLOCK, Clock } from "../../common/platform";
import { badRequest, conflict, fail, forbidden, isUniqueViolation, notFound } from "../../common/errors";
import { ReportService } from "../reports/report.service";
import { SessionService } from "../sessions/session.service";
import { SharingService } from "./sharing.service";

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const code = (n: number) => Array.from(randomBytes(n), (b) => ALPHABET[b % ALPHABET.length]).join("");
const DAY = 86_400_000;

export interface ClassRow {
  id: string;
  school_id: string;
  teacher_id: string;
  exam_id: string;
  exam_code: ExamId;
  name: string;
  school_name: string;
  archived_at: Date | null;
}

const SELECT_CLASS = `SELECT c.id, c.school_id, c.teacher_id, c.exam_id, e.code AS exam_code, c.name, s.name AS school_name, c.archived_at
                      FROM classes c JOIN exams e ON e.id = c.exam_id JOIN schools s ON s.id = c.school_id`;

/**
 * Teachers' classes (R1.9): create, invite, assign drills, run supervised sittings, and see how the class is doing.
 * A teacher or school admin sees a student's results only if SharingService says the student shares them with the school.
 */
@Injectable()
export class ClassService {
  constructor(
    @Inject(DB) private db: Db,
    @Inject(CLOCK) private clock: Clock,
    @Inject(SharingService) private sharing: SharingService,
    @Inject(ReportService) private reports: ReportService,
    @Inject(SessionService) private sessions: SessionService,
  ) {}

  // ------------------------------------------------------------ access

  /** The class, if this user may see it (its own verified teacher, or an admin of its school). Otherwise it does not exist for them. */
  async classFor(user: AuthUser, classId: string): Promise<ClassRow> {
    const c = await one<ClassRow>(this.db, `${SELECT_CLASS} WHERE c.id = $1`, [classId]);
    if (!c) return notFound("class_not_found");
    const admin = schoolIdsFor(user, "school_admin").includes(c.school_id);
    const teacher = c.teacher_id === user.id && schoolIdsFor(user, "teacher").includes(c.school_id);
    if (!admin && !teacher) return notFound("class_not_found");
    return c;
  }

  private async activeClassFor(user: AuthUser, classId: string): Promise<ClassRow> {
    const c = await this.classFor(user, classId);
    if (c.archived_at) return conflict("class_archived", "This class has been archived.");
    return c;
  }

  private async memberIds(classId: string, db: Db = this.db): Promise<{ id: string; nickname: string; joinedAt: Date }[]> {
    const rows = await all<{ id: string; nickname: string; joined_at: Date }>(
      db,
      `SELECT u.id, u.nickname, m.joined_at FROM class_members m JOIN users u ON u.id = m.student_id
       WHERE m.class_id = $1 AND m.left_at IS NULL AND u.deleted_at IS NULL ORDER BY u.nickname`,
      [classId],
    );
    return rows.map((r) => ({ id: r.id, nickname: r.nickname, joinedAt: r.joined_at }));
  }

  // ------------------------------------------------------------ classes

  async create(user: AuthUser, input: { name: string; exam: ExamId; schoolId?: string }) {
    const schools = [...new Set([...schoolIdsFor(user, "teacher"), ...schoolIdsFor(user, "school_admin")])];
    if (schools.length === 0) return forbidden("Your school has not verified you yet.");
    const schoolId = input.schoolId ?? (schools.length === 1 ? schools[0]! : null);
    if (!schoolId) return badRequest("school_required", "Choose which school this class belongs to.");
    if (!schools.includes(schoolId)) return forbidden("You are not verified for that school.");
    const exam = await one<{ id: string }>(this.db, "SELECT id FROM exams WHERE code = $1", [input.exam]);
    if (!exam) return notFound("exam_not_found");
    const row = await one<{ id: string }>(this.db, "INSERT INTO classes (school_id, teacher_id, exam_id, name) VALUES ($1,$2,$3,$4) RETURNING id", [schoolId, user.id, exam.id, input.name.trim()]);
    return { id: row!.id, name: input.name.trim(), exam: input.exam, schoolId };
  }

  async mine(user: AuthUser) {
    const rows = await all<{ id: string; name: string; exam: ExamId; school_name: string; members: string; archived_at: Date | null }>(
      this.db,
      `SELECT c.id, c.name, e.code AS exam, s.name AS school_name, c.archived_at,
              (SELECT count(*) FROM class_members m WHERE m.class_id = c.id AND m.left_at IS NULL) AS members
       FROM classes c JOIN exams e ON e.id = c.exam_id JOIN schools s ON s.id = c.school_id
       WHERE c.teacher_id = $1 AND c.archived_at IS NULL ORDER BY c.created_at DESC`,
      [user.id],
    );
    return { classes: rows.map((r) => ({ id: r.id, name: r.name, exam: r.exam, school: r.school_name, members: Number(r.members) })) };
  }

  async archive(user: AuthUser, classId: string) {
    const c = await this.classFor(user, classId);
    await this.db.query("UPDATE classes SET archived_at = coalesce(archived_at, $2) WHERE id = $1", [c.id, this.clock.now()]);
    return { archived: true };
  }

  /** A short code the teacher gives to the class. Re-used while it is still valid. */
  async invite(user: AuthUser, classId: string) {
    const c = await this.activeClassFor(user, classId);
    const now = this.clock.now();
    const existing = await one<{ code: string; expires_at: Date }>(
      this.db,
      "SELECT code, expires_at FROM invite_codes WHERE kind = 'class_join' AND target_id = $1 AND owner_id = $2 AND expires_at > $3 ORDER BY created_at DESC LIMIT 1",
      [c.id, user.id, new Date(now.getTime() + 2 * DAY)],
    );
    if (existing) return { code: existing.code, expiresAt: existing.expires_at };
    const expires = new Date(now.getTime() + 30 * DAY);
    const c8 = code(8);
    await this.db.query("INSERT INTO invite_codes (code, kind, owner_id, target_id, expires_at) VALUES ($1,'class_join',$2,$3,$4)", [c8, user.id, c.id, expires]);
    return { code: c8, expiresAt: expires };
  }

  async members(user: AuthUser, classId: string) {
    const c = await this.classFor(user, classId);
    const members = await this.memberIds(c.id);
    const shared = await this.sharing.sharedWithSchool(c.school_id, members.map((m) => m.id));
    // who has joined is the teacher's business; whether results are shown depends on the student's sharing
    return { class: { id: c.id, name: c.name }, members: members.map((m) => ({ id: m.id, nickname: m.nickname, joinedAt: m.joinedAt, resultsShared: shared.has(m.id) })) };
  }

  async removeMember(user: AuthUser, classId: string, studentId: string) {
    const c = await this.classFor(user, classId);
    const r = await this.db.query("UPDATE class_members SET left_at = $3 WHERE class_id = $1 AND student_id = $2 AND left_at IS NULL RETURNING 1 AS x", [c.id, studentId, this.clock.now()]);
    if (r.rows.length === 0) return notFound("member_not_found");
    return { removed: true };
  }

  // ------------------------------------------------------------ student side

  async join(student: AuthUser, rawCode: string) {
    if (student.status !== "active") return forbidden("Ask a parent or guardian to confirm your account before you join a class.");
    const now = this.clock.now();
    return this.db.tx(async (tx) => {
      const inv = await one<{ id: string; target_id: string; max_uses: number | null; uses: number; expires_at: Date | null }>(
        tx,
        "SELECT id, target_id, max_uses, uses, expires_at FROM invite_codes WHERE code = $1 AND kind = 'class_join' FOR UPDATE",
        [rawCode.trim().toUpperCase()],
      );
      if (!inv || (inv.expires_at && inv.expires_at <= now) || (inv.max_uses !== null && inv.uses >= inv.max_uses)) {
        return badRequest("code_invalid", "That class code is not valid any more. Ask your teacher for a new one.");
      }
      const c = await one<ClassRow>(tx, `${SELECT_CLASS} WHERE c.id = $1 AND c.archived_at IS NULL`, [inv.target_id]);
      if (!c) return badRequest("code_invalid", "That class is not open any more.");
      const profile = await one<{ school_id: string | null }>(tx, "SELECT school_id FROM student_profiles WHERE user_id = $1", [student.id]);
      if (profile?.school_id && profile.school_id !== c.school_id) {
        return conflict("different_school", `Your profile says a different school from ${c.school_name}. Update your school in your profile first.`);
      }
      const existing = await one<{ left_at: Date | null }>(tx, "SELECT left_at FROM class_members WHERE class_id = $1 AND student_id = $2", [c.id, student.id]);
      if (existing && existing.left_at === null) return { classId: c.id, name: c.name, school: c.school_name, alreadyMember: true };
      if (existing) await tx.query("UPDATE class_members SET left_at = NULL, joined_at = $3 WHERE class_id = $1 AND student_id = $2", [c.id, student.id, now]);
      else await tx.query("INSERT INTO class_members (class_id, student_id, joined_at) VALUES ($1,$2,$3)", [c.id, student.id, now]);
      await tx.query("UPDATE invite_codes SET uses = uses + 1 WHERE id = $1", [inv.id]);
      // being in a school's class means that school is the student's school; it still sees nothing without a seat and consent
      if (profile && !profile.school_id) await tx.query("UPDATE student_profiles SET school_id = $2, joined_via = CASE WHEN joined_via = 'direct' THEN 'school' ELSE joined_via END WHERE user_id = $1", [student.id, c.school_id]);
      return { classId: c.id, name: c.name, school: c.school_name, alreadyMember: false };
    });
  }

  async myClasses(student: AuthUser) {
    const rows = await all<{ id: string; name: string; school: string; exam: ExamId; teacher: string }>(
      this.db,
      `SELECT c.id, c.name, s.name AS school, e.code AS exam, t.nickname AS teacher
       FROM class_members m JOIN classes c ON c.id = m.class_id AND c.archived_at IS NULL JOIN schools s ON s.id = c.school_id
       JOIN exams e ON e.id = c.exam_id JOIN users t ON t.id = c.teacher_id
       WHERE m.student_id = $1 AND m.left_at IS NULL ORDER BY c.name`,
      [student.id],
    );
    return { classes: rows };
  }

  async leave(student: AuthUser, classId: string) {
    const r = await this.db.query("UPDATE class_members SET left_at = $3 WHERE class_id = $1 AND student_id = $2 AND left_at IS NULL RETURNING 1 AS x", [classId, student.id, this.clock.now()]);
    if (r.rows.length === 0) return notFound("not_a_member");
    return { left: true };
  }

  // ------------------------------------------------------------ the class at a glance

  async overview(user: AuthUser, classId: string) {
    const c = await this.classFor(user, classId);
    const now = this.clock.now();
    const members = await this.memberIds(c.id);
    const shared = await this.sharing.sharedWithSchool(c.school_id, members.map((m) => m.id));
    const visible = members.filter((m) => shared.has(m.id));

    const groups: Record<"high_risk" | "ready_with_work" | "ready" | "not_enough_data", { id: string; nickname: string }[]> = { high_risk: [], ready_with_work: [], ready: [], not_enough_data: [] };
    const ranges: { low: number; mid: number; high: number }[] = [];
    const benchmarks = { likely: 0, possible: 0, unlikely: 0 };
    for (const m of visible) {
      const s = await this.reports.standing(m.id, c.exam_code);
      groups[s.readiness.level].push({ id: m.id, nickname: m.nickname });
      if (s.forecast.status === "ok") {
        if (s.forecast.kind === "utme_scaled") ranges.push({ low: s.forecast.low, mid: s.forecast.mid, high: s.forecast.high });
        else benchmarks[s.forecast.benchmark]++;
      }
    }
    const avg = (k: "low" | "mid" | "high") => Math.round(ranges.reduce((t, r) => t + r[k], 0) / ranges.length);

    // the five topics this class gets wrong most, from first attempts only (a topic needs 5 first attempts to count)
    const weakest =
      visible.length === 0
        ? []
        : await all<{ topic_id: string; topic: string; subject: string; questions: string; wrong: string }>(
            this.db,
            `WITH first AS (
               SELECT DISTINCT ON (a.student_id, a.question_id) a.topic_id, a.subject, a.correct
               FROM attempts a JOIN exam_sessions s ON s.id = a.session_id JOIN exam_editions ed ON ed.id = s.exam_edition_id
               WHERE a.student_id = ANY($1::uuid[]) AND ed.exam_id = $2 ORDER BY a.student_id, a.question_id, a.id)
             SELECT f.topic_id, t.name AS topic, f.subject, count(*) AS questions, count(*) FILTER (WHERE NOT f.correct) AS wrong
             FROM first f JOIN topics t ON t.id = f.topic_id GROUP BY f.topic_id, t.name, f.subject HAVING count(*) >= 5
             ORDER BY (count(*) FILTER (WHERE NOT f.correct))::float / count(*) DESC, count(*) DESC LIMIT 5`,
            [visible.map((m) => m.id), c.exam_id],
          );

    // inactive: nothing answered in the last 7 Lagos days (or ever)
    const since = new Date(now.getTime() - 7 * DAY);
    const active = new Set(
      visible.length === 0
        ? []
        : (await all<{ student_id: string }>(this.db, "SELECT DISTINCT student_id FROM attempts WHERE student_id = ANY($1::uuid[]) AND created_at >= $2", [visible.map((m) => m.id), since])).map((r) => r.student_id),
    );
    const lastSeen = new Map(
      visible.length === 0 ? [] : (await all<{ student_id: string; last: Date }>(this.db, "SELECT student_id, max(created_at) AS last FROM attempts WHERE student_id = ANY($1::uuid[]) GROUP BY student_id", [visible.map((m) => m.id)])).map((r) => [r.student_id, r.last] as const),
    );

    return {
      class: { id: c.id, name: c.name, exam: c.exam_code },
      beta: true,
      members: members.length,
      resultsShared: visible.length,
      resultsNotShared: members.length - visible.length,
      notSharedNote: members.length - visible.length > 0 ? "These students have not shared results with the school, so they are not counted below." : null,
      averagePredicted: ranges.length ? { low: avg("low"), mid: avg("mid"), high: avg("high"), students: ranges.length } : null,
      graded: c.exam_code === "UTME" || c.exam_code === "POST_UTME" ? null : benchmarks,
      byRisk: groups,
      weakestTopics: weakest.map((w) => ({ topicId: w.topic_id, topic: w.topic, subject: w.subject, questions: Number(w.questions), wrongPercent: Math.round((Number(w.wrong) / Number(w.questions)) * 100) })),
      inactive: visible.filter((m) => !active.has(m.id)).map((m) => ({ id: m.id, nickname: m.nickname, lastActiveAt: lastSeen.get(m.id) ?? null })),
    };
  }

  /** One student's standing, if (and only if) they share results with the school. */
  async student(user: AuthUser, classId: string, studentId: string) {
    const c = await this.classFor(user, classId);
    const m = (await this.memberIds(c.id)).find((x) => x.id === studentId);
    if (!m) return notFound("member_not_found");
    const shared = await this.sharing.sharedWithSchool(c.school_id, [studentId]);
    if (!shared.has(studentId)) return { id: m.id, nickname: m.nickname, resultsShared: false, message: "This student has not shared results with the school." };
    const s = await this.reports.standing(studentId, c.exam_code);
    const recent = await all<{ kind: string; taken_at: Date; overall_percent: string; supervised: boolean }>(
      this.db,
      "SELECT kind, taken_at, overall_percent, supervised FROM session_results WHERE student_id = $1 AND exam_edition_id IN (SELECT id FROM exam_editions WHERE exam_id = $2) ORDER BY taken_at DESC LIMIT 10",
      [studentId, c.exam_id],
    );
    return {
      id: m.id,
      nickname: m.nickname,
      resultsShared: true,
      prediction: s.forecast,
      target: s.target,
      readiness: s.readiness,
      weakTopics: s.weakTopics,
      recentTests: recent.map((r) => ({ kind: r.kind, takenAt: r.taken_at, percent: Number(r.overall_percent), supervised: r.supervised })),
    };
  }

  // ------------------------------------------------------------ assignments

  async createAssignment(user: AuthUser, classId: string, input: { title: string; kind: "drill" | "challenge"; subject: string; topicId?: string; count: number; dueAt: Date }) {
    const c = await this.activeClassFor(user, classId);
    const now = this.clock.now();
    if (input.dueAt <= now) return badRequest("due_in_past", "Choose a due date in the future.");
    if (input.dueAt.getTime() > now.getTime() + 90 * DAY) return badRequest("due_too_far", "Choose a due date within 90 days.");
    const subject = await one<{ code: string }>(this.db, "SELECT code FROM subjects WHERE code = $1", [input.subject]);
    if (!subject) return badRequest("subject_invalid", `${input.subject} is not a subject.`);
    const pool = await all<{ question_id: string }>(
      this.db,
      `SELECT DISTINCT ON (v.question_id) v.question_id
       FROM question_versions v JOIN question_exams qe ON qe.question_version_id = v.id
       WHERE v.status = 'approved' AND qe.exam_id = $1 AND v.subject = $2 ${input.topicId ? "AND v.topic_id = $3" : ""}
       ORDER BY v.question_id, v.version DESC`,
      input.topicId ? [c.exam_id, input.subject, input.topicId] : [c.exam_id, input.subject],
    );
    if (pool.length < 5) return fail(409, "not_enough_questions", "There are not enough approved questions for that yet. Try a wider topic or another subject.", { available: pool.length });
    // a random but fixed set, so the whole class answers the same questions
    const chosen = pool
      .map((r) => ({ id: r.question_id, k: randomBytes(4).readUInt32BE() }))
      .sort((a, b) => a.k - b.k)
      .slice(0, input.count)
      .map((r) => r.id);
    const row = await one<{ id: string }>(
      this.db,
      `INSERT INTO class_assignments (class_id, kind, title, subject, topic_id, question_ids, due_at, created_by)
       VALUES ($1,$2,$3,$4,$5,$6::uuid[],$7,$8) RETURNING id`,
      [c.id, input.kind, input.title.trim(), input.subject, input.topicId ?? null, chosen, input.dueAt, user.id],
    );
    return { id: row!.id, questions: chosen.length, dueAt: input.dueAt };
  }

  /** Completion and scores are shown for students who share results; everyone else is only counted. */
  async assignments(user: AuthUser, classId: string) {
    const c = await this.classFor(user, classId);
    const members = await this.memberIds(c.id);
    const shared = await this.sharing.sharedWithSchool(c.school_id, members.map((m) => m.id));
    const list = await all<{ id: string; kind: string; title: string; subject: string; questions: number; due_at: Date; cancelled_at: Date | null }>(
      this.db,
      "SELECT id, kind, title, subject, cardinality(question_ids) AS questions, due_at, cancelled_at FROM class_assignments WHERE class_id = $1 ORDER BY due_at DESC LIMIT 50",
      [c.id],
    );
    const results = list.length ? await this.assignmentScores(list.map((a) => a.id), members.map((m) => m.id)) : [];
    return {
      assignments: list.map((a) => {
        const mine = results.filter((r) => r.assignmentId === a.id && shared.has(r.studentId));
        return {
          id: a.id,
          kind: a.kind,
          title: a.title,
          subject: a.subject,
          questions: a.questions,
          dueAt: a.due_at,
          cancelled: a.cancelled_at !== null,
          members: members.length,
          resultsShared: shared.size,
          completed: mine.length,
          averagePercent: mine.length ? Math.round(mine.reduce((t, r) => t + r.percent, 0) / mine.length) : null,
          students: members
            .filter((m) => shared.has(m.id))
            .map((m) => {
              const r = mine.find((x) => x.studentId === m.id);
              return { id: m.id, nickname: m.nickname, done: !!r, percent: r?.percent ?? null, late: r ? r.submittedAt > a.due_at : false };
            }),
        };
      }),
    };
  }

  /** The best finished attempt each student made at each assignment. */
  private async assignmentScores(assignmentIds: string[], studentIds: string[]) {
    if (studentIds.length === 0) return [];
    const rows = await all<{ assignment_id: string; student_id: string; submitted_at: Date; correct: string; total: string }>(
      this.db,
      `SELECT DISTINCT ON (s.assignment_id, s.student_id) s.assignment_id, s.student_id, s.submitted_at,
              (SELECT count(*) FROM attempts a WHERE a.session_id = s.id AND a.correct) AS correct,
              (SELECT count(*) FROM session_questions q WHERE q.session_id = s.id) AS total
       FROM exam_sessions s
       WHERE s.assignment_id = ANY($1::uuid[]) AND s.student_id = ANY($2::uuid[]) AND s.status IN ('submitted','auto_submitted')
       ORDER BY s.assignment_id, s.student_id, (SELECT count(*) FROM attempts a WHERE a.session_id = s.id AND a.correct) DESC, s.submitted_at`,
      [assignmentIds, studentIds],
    );
    return rows.map((r) => ({ assignmentId: r.assignment_id, studentId: r.student_id, submittedAt: r.submitted_at, percent: Number(r.total) === 0 ? 0 : Math.round((Number(r.correct) / Number(r.total)) * 100) }));
  }

  async cancelAssignment(user: AuthUser, classId: string, assignmentId: string) {
    const c = await this.classFor(user, classId);
    const r = await this.db.query("UPDATE class_assignments SET cancelled_at = coalesce(cancelled_at, $3) WHERE id = $1 AND class_id = $2 RETURNING 1 AS x", [assignmentId, c.id, this.clock.now()]);
    if (r.rows.length === 0) return notFound("assignment_not_found");
    return { cancelled: true };
  }

  /** What the student has been set, newest due date first. */
  async myAssignments(student: AuthUser) {
    const rows = await all<{ id: string; class_name: string; kind: string; title: string; subject: string; questions: number; due_at: Date }>(
      this.db,
      `SELECT a.id, c.name AS class_name, a.kind, a.title, a.subject, cardinality(a.question_ids) AS questions, a.due_at
       FROM class_assignments a JOIN classes c ON c.id = a.class_id AND c.archived_at IS NULL
       JOIN class_members m ON m.class_id = c.id AND m.student_id = $1 AND m.left_at IS NULL
       WHERE a.cancelled_at IS NULL ORDER BY a.due_at DESC LIMIT 50`,
      [student.id],
    );
    const now = this.clock.now();
    const done = rows.length ? await this.assignmentScores(rows.map((r) => r.id), [student.id]) : [];
    return {
      assignments: rows.map((a) => {
        const d = done.find((x) => x.assignmentId === a.id);
        return { id: a.id, class: a.class_name, kind: a.kind, title: a.title, subject: a.subject, questions: a.questions, dueAt: a.due_at, status: d ? "done" : a.due_at < now ? "overdue" : "todo", percent: d?.percent ?? null };
      }),
    };
  }

  async startAssignment(student: AuthUser, assignmentId: string) {
    const a = await one<{ id: string; question_ids: string[]; exam_code: ExamId; cancelled_at: Date | null }>(
      this.db,
      `SELECT a.id, a.question_ids, e.code AS exam_code, a.cancelled_at FROM class_assignments a
       JOIN classes c ON c.id = a.class_id AND c.archived_at IS NULL JOIN exams e ON e.id = c.exam_id
       JOIN class_members m ON m.class_id = c.id AND m.student_id = $2 AND m.left_at IS NULL WHERE a.id = $1`,
      [assignmentId, student.id],
    );
    if (!a || a.cancelled_at) return notFound("assignment_not_found");
    return this.sessions.start(student, { kind: "drill", exam: a.exam_code, purpose: "assignment", questionIds: a.question_ids, assignmentId: a.id });
  }

  // ------------------------------------------------------------ supervised sittings

  async createSitting(user: AuthUser, classId: string, input: { kind: "diagnostic" | "full_mock"; windowMinutes: number }) {
    const c = await this.activeClassFor(user, classId);
    const now = this.clock.now();
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        const row = await one<{ id: string; code: string }>(
          this.db,
          "INSERT INTO class_sessions (class_id, kind, code, opens_at, closes_at, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, code",
          [c.id, input.kind, code(6), now, new Date(now.getTime() + input.windowMinutes * 60_000), user.id],
        );
        return { id: row!.id, code: row!.code, kind: input.kind, opensAt: now, closesAt: new Date(now.getTime() + input.windowMinutes * 60_000) };
      } catch (e) {
        if (!isUniqueViolation(e)) throw e;
      }
    }
    return fail(500, "code_unavailable", "Could not create a start code. Please try again.");
  }

  async closeSitting(user: AuthUser, classId: string, sittingId: string) {
    const c = await this.classFor(user, classId);
    const r = await this.db.query("UPDATE class_sessions SET closed_at = coalesce(closed_at, $3) WHERE id = $1 AND class_id = $2 RETURNING 1 AS x", [sittingId, c.id, this.clock.now()]);
    if (r.rows.length === 0) return notFound("sitting_not_found");
    return { closed: true };
  }

  async sittings(user: AuthUser, classId: string) {
    const c = await this.classFor(user, classId);
    const now = this.clock.now();
    const members = await this.memberIds(c.id);
    const shared = await this.sharing.sharedWithSchool(c.school_id, members.map((m) => m.id));
    const list = await all<{ id: string; kind: string; code: string; opens_at: Date; closes_at: Date; closed_at: Date | null }>(
      this.db,
      "SELECT id, kind, code, opens_at, closes_at, closed_at FROM class_sessions WHERE class_id = $1 ORDER BY opens_at DESC LIMIT 20",
      [c.id],
    );
    const out = [];
    for (const s of list) {
      const taken = await all<{ student_id: string; status: string; percent: string | null }>(
        this.db,
        `SELECT x.student_id, x.status, r.overall_percent AS percent FROM exam_sessions x LEFT JOIN session_results r ON r.session_id = x.id
         WHERE x.class_session_id = $1 AND x.status <> 'abandoned'`,
        [s.id],
      );
      out.push({
        id: s.id,
        kind: s.kind,
        code: s.closed_at || s.closes_at <= now ? null : s.code,
        open: !s.closed_at && s.closes_at > now,
        opensAt: s.opens_at,
        closesAt: s.closes_at,
        joined: taken.length,
        finished: taken.filter((t) => t.status !== "in_progress").length,
        // scores only for students who share results with the school
        results: taken.filter((t) => shared.has(t.student_id) && t.percent !== null).map((t) => ({ studentId: t.student_id, nickname: members.find((m) => m.id === t.student_id)?.nickname ?? "Student", percent: Number(t.percent) })),
        resultsHidden: taken.filter((t) => !shared.has(t.student_id)).length,
      });
    }
    return { sittings: out };
  }

  /** A student enters the code the teacher read out. Supervised sittings never use up the student's own free monthly mock. */
  async joinSitting(student: AuthUser, rawCode: string) {
    const now = this.clock.now();
    const s = await one<{ id: string; class_id: string; kind: "diagnostic" | "full_mock"; opens_at: Date; closes_at: Date; closed_at: Date | null; exam_code: ExamId }>(
      this.db,
      `SELECT x.id, x.class_id, x.kind, x.opens_at, x.closes_at, x.closed_at, e.code AS exam_code
       FROM class_sessions x JOIN classes c ON c.id = x.class_id AND c.archived_at IS NULL JOIN exams e ON e.id = c.exam_id
       JOIN class_members m ON m.class_id = c.id AND m.student_id = $2 AND m.left_at IS NULL
       WHERE x.code = $1`,
      [rawCode.trim().toUpperCase(), student.id],
    );
    if (!s) return badRequest("code_invalid", "That start code is not right. Check it with your teacher.");
    if (s.closed_at || s.closes_at <= now || s.opens_at > now) return fail(409, "sitting_closed", "This test is not open any more.");
    const taken = await one<{ id: string; status: string }>(this.db, "SELECT id, status FROM exam_sessions WHERE class_session_id = $1 AND student_id = $2 AND status <> 'abandoned' ORDER BY started_at DESC LIMIT 1", [s.id, student.id]);
    if (taken?.status === "in_progress") return { resumed: true, sessionId: taken.id };
    if (taken) return conflict("already_taken", "You have already taken this test.");
    const started = (await this.sessions.start(student, { kind: s.kind, exam: s.exam_code, supervised: true, classSessionId: s.id })) as { session: { id: string } };
    return { resumed: false, sessionId: started.session.id };
  }
}
