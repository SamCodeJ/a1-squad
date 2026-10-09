import { AnalyticsService } from "../analytics/analytics.service";
import { Inject, Injectable } from "@nestjs/common";
import { DEFAULT_BOARDS, ExamId, LEADERBOARD_MEASURES, LeaderboardMeasure, LeaderboardPeriod, goalProgress, lagosDay } from "@a1/core";
import { randomBytes } from "node:crypto";
import { DB, Db, all, one } from "../../db/db";
import { AuthUser, schoolIdsFor } from "../../common/auth";
import { AppConfig, CLOCK, CONFIG, Clock } from "../../common/platform";
import { badRequest, conflict, forbidden, notFound } from "../../common/errors";
import { dayString } from "../billing/pass.service";
import { SharingService } from "../classes/sharing.service";
import { pickQuestionSet } from "../classes/question-set";
import { SessionService } from "../sessions/session.service";
import { LeaderboardService } from "./leaderboard.service";

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const code = (n: number) => Array.from(randomBytes(n), (b) => ALPHABET[b % ALPHABET.length]).join("");
const DAY = 86_400_000;
/** One student can belong to this many friend groups, so the boards and the home screen stay readable. */
export const MAX_FRIEND_GROUPS = 10;

export type ScopeType = "class" | "friends";
type Viewer = "student" | "owner" | "teacher" | "staff";

interface Scope {
  type: ScopeType;
  id: string;
  name: string;
  exam: ExamId;
  examId: string;
  boards: LeaderboardMeasure[];
  viewer: Viewer;
  schoolId: string | null;
  /** The people the boards and goals are about. */
  memberIds: string[];
}

const asMeasures = (xs: string[]): LeaderboardMeasure[] => xs.filter((x): x is LeaderboardMeasure => (LEADERBOARD_MEASURES as readonly string[]).includes(x));

/** Friend groups, class and group boards, goals and group challenges (R1.8). No chat anywhere: groups are numbers and nicknames only. */
@Injectable()
export class GroupService {
  constructor(
    @Inject(DB) private db: Db,
    @Inject(CLOCK) private clock: Clock,
    @Inject(CONFIG) private cfg: AppConfig,
    @Inject(SharingService) private sharing: SharingService,
    @Inject(LeaderboardService) private boards: LeaderboardService,
    @Inject(SessionService) private sessions: SessionService,
    @Inject(AnalyticsService) private analytics: AnalyticsService,
  ) {}

  private requireActive(student: AuthUser) {
    if (student.status !== "active") forbidden("Ask a parent or guardian to confirm your account first.");
  }

  // ------------------------------------------------------------ friend groups

  async create(student: AuthUser, input: { name: string; exam: ExamId; maxSize?: number }) {
    this.requireActive(student);
    const exam = await one<{ id: string }>(this.db, "SELECT id FROM exams WHERE code = $1", [input.exam]);
    if (!exam) return notFound("exam_not_found");
    const maxSize = input.maxSize ?? this.cfg.GROUP_MAX_SIZE;
    if (maxSize > this.cfg.GROUP_MAX_SIZE) return badRequest("size_too_big", `A group can have at most ${this.cfg.GROUP_MAX_SIZE} students.`);
    const now = this.clock.now();
    return this.db.tx(async (tx) => {
      const n = await one<{ n: string }>(tx, "SELECT count(*)::text AS n FROM friend_group_members m JOIN friend_groups g ON g.id = m.group_id AND g.archived_at IS NULL WHERE m.student_id = $1 AND m.left_at IS NULL", [student.id]);
      if (Number(n!.n) >= MAX_FRIEND_GROUPS) return conflict("too_many_groups", `You can be in up to ${MAX_FRIEND_GROUPS} groups. Leave one first.`);
      const g = await one<{ id: string }>(tx, "INSERT INTO friend_groups (owner_id, exam_id, name, max_size) VALUES ($1,$2,$3,$4) RETURNING id", [student.id, exam.id, input.name.trim(), maxSize]);
      await tx.query("INSERT INTO friend_group_members (group_id, student_id, role, joined_at) VALUES ($1,$2,'owner',$3)", [g!.id, student.id, now]);
      return { id: g!.id, name: input.name.trim(), exam: input.exam, maxSize, boards: [...DEFAULT_BOARDS] };
    });
  }

  private async friendGroup(groupId: string) {
    return one<{ id: string; owner_id: string; exam_id: string; exam_code: ExamId; name: string; max_size: number; boards: string[]; archived_at: Date | null }>(
      this.db,
      "SELECT g.id, g.owner_id, g.exam_id, e.code AS exam_code, g.name, g.max_size, g.boards, g.archived_at FROM friend_groups g JOIN exams e ON e.id = g.exam_id WHERE g.id = $1",
      [groupId],
    );
  }

  /** A short code a member can share. Any member may invite; the group size limit is checked when someone joins. */
  async invite(student: AuthUser, groupId: string) {
    const scope = await this.scope(student, "friends", groupId);
    const now = this.clock.now();
    const existing = await one<{ code: string; expires_at: Date }>(
      this.db,
      "SELECT code, expires_at FROM invite_codes WHERE kind = 'friend_group' AND target_id = $1 AND owner_id = $2 AND expires_at > $3 ORDER BY created_at DESC LIMIT 1",
      [scope.id, student.id, new Date(now.getTime() + 2 * DAY)],
    );
    if (existing) return { code: existing.code, expiresAt: existing.expires_at };
    const expires = new Date(now.getTime() + 14 * DAY);
    const c8 = code(8);
    await this.db.query("INSERT INTO invite_codes (code, kind, owner_id, target_id, expires_at) VALUES ($1,'friend_group',$2,$3,$4)", [c8, student.id, scope.id, expires]);
    return { code: c8, expiresAt: expires };
  }

  async join(student: AuthUser, rawCode: string) {
    this.requireActive(student);
    const now = this.clock.now();
    const out = await this.db.tx(async (tx) => {
      const inv = await one<{ id: string; target_id: string; expires_at: Date | null }>(tx, "SELECT id, target_id, expires_at FROM invite_codes WHERE code = $1 AND kind = 'friend_group' FOR UPDATE", [rawCode.trim().toUpperCase()]);
      if (!inv || (inv.expires_at && inv.expires_at <= now)) return badRequest("code_invalid", "That group code is not valid any more. Ask your friend for a new one.");
      const g = await one<{ id: string; name: string; max_size: number; exam_code: string }>(
        tx,
        "SELECT g.id, g.name, g.max_size, e.code AS exam_code FROM friend_groups g JOIN exams e ON e.id = g.exam_id WHERE g.id = $1 AND g.archived_at IS NULL FOR UPDATE OF g",
        [inv.target_id],
      );
      if (!g) return badRequest("code_invalid", "That group is not open any more.");
      const existing = await one<{ left_at: Date | null }>(tx, "SELECT left_at FROM friend_group_members WHERE group_id = $1 AND student_id = $2", [g.id, student.id]);
      if (existing && existing.left_at === null) return { id: g.id, name: g.name, alreadyMember: true };
      const size = await one<{ n: string }>(tx, "SELECT count(*)::text AS n FROM friend_group_members WHERE group_id = $1 AND left_at IS NULL", [g.id]);
      if (Number(size!.n) >= g.max_size) return conflict("group_full", "This group is full.");
      const mine = await one<{ n: string }>(tx, "SELECT count(*)::text AS n FROM friend_group_members m JOIN friend_groups x ON x.id = m.group_id AND x.archived_at IS NULL WHERE m.student_id = $1 AND m.left_at IS NULL", [student.id]);
      if (Number(mine!.n) >= MAX_FRIEND_GROUPS) return conflict("too_many_groups", `You can be in up to ${MAX_FRIEND_GROUPS} groups. Leave one first.`);
      if (existing) await tx.query("UPDATE friend_group_members SET left_at = NULL, joined_at = $3, role = 'member' WHERE group_id = $1 AND student_id = $2", [g.id, student.id, now]);
      else await tx.query("INSERT INTO friend_group_members (group_id, student_id, joined_at) VALUES ($1,$2,$3)", [g.id, student.id, now]);
      return { id: g.id, name: g.name, alreadyMember: false };
    });
    if (!out.alreadyMember) await this.analytics.track("group_joined", student.id, { kind: "friends" });
    return out;
  }

  async leave(student: AuthUser, groupId: string) {
    const g = await this.friendGroup(groupId);
    if (!g) return notFound("group_not_found");
    return this.db.tx(async (tx) => {
      const r = await tx.query("UPDATE friend_group_members SET left_at = $3 WHERE group_id = $1 AND student_id = $2 AND left_at IS NULL RETURNING 1 AS x", [groupId, student.id, this.clock.now()]);
      if (r.rows.length === 0) return notFound("not_a_member");
      if (g.owner_id === student.id) {
        // the longest-standing member takes over; with nobody left the group is archived
        const next = await one<{ student_id: string }>(tx, "SELECT student_id FROM friend_group_members WHERE group_id = $1 AND left_at IS NULL ORDER BY joined_at LIMIT 1", [groupId]);
        if (next) {
          await tx.query("UPDATE friend_groups SET owner_id = $2 WHERE id = $1", [groupId, next.student_id]);
          await tx.query("UPDATE friend_group_members SET role = 'owner' WHERE group_id = $1 AND student_id = $2", [groupId, next.student_id]);
        } else await tx.query("UPDATE friend_groups SET archived_at = $2 WHERE id = $1", [groupId, this.clock.now()]);
        await tx.query("UPDATE friend_group_members SET role = 'member' WHERE group_id = $1 AND student_id = $2", [groupId, student.id]);
      }
      return { left: true };
    });
  }

  async removeMember(student: AuthUser, groupId: string, memberId: string) {
    const scope = await this.scope(student, "friends", groupId);
    if (scope.viewer !== "owner") return forbidden("Only the person who made the group can remove someone.");
    if (memberId === student.id) return badRequest("use_leave", "Use Leave group to leave your own group.");
    const r = await this.db.query("UPDATE friend_group_members SET left_at = $3 WHERE group_id = $1 AND student_id = $2 AND left_at IS NULL RETURNING 1 AS x", [groupId, memberId, this.clock.now()]);
    if (r.rows.length === 0) return notFound("member_not_found");
    return { removed: true };
  }

  async rename(student: AuthUser, groupId: string, name: string) {
    const scope = await this.scope(student, "friends", groupId);
    if (scope.viewer !== "owner") return forbidden("Only the person who made the group can rename it.");
    await this.db.query("UPDATE friend_groups SET name = $2 WHERE id = $1", [groupId, name.trim()]);
    return { id: groupId, name: name.trim() };
  }

  async members(user: AuthUser, type: ScopeType, id: string) {
    const scope = await this.scope(user, type, id);
    const rows = await all<{ id: string; nickname: string; role?: string }>(
      this.db,
      type === "friends"
        ? "SELECT u.id, u.nickname, m.role FROM friend_group_members m JOIN users u ON u.id = m.student_id WHERE m.group_id = $1 AND m.left_at IS NULL AND u.deleted_at IS NULL ORDER BY m.joined_at"
        : "SELECT u.id, u.nickname FROM class_members m JOIN users u ON u.id = m.student_id WHERE m.class_id = $1 AND m.left_at IS NULL AND u.deleted_at IS NULL ORDER BY u.nickname",
      [scope.id],
    );
    return { group: { type, id, name: scope.name }, members: rows.map((r) => ({ nickname: r.nickname, ...(r.role ? { role: r.role } : {}) })) };
  }

  // ------------------------------------------------------------ scopes

  /** The class or friend group, if this user may look at it. Anything else is "not found" so ids reveal nothing. */
  async scope(user: AuthUser, type: ScopeType, id: string): Promise<Scope> {
    if (type === "friends") {
      const g = await this.friendGroup(id);
      const mine = g ? await one<{ role: string }>(this.db, "SELECT role FROM friend_group_members WHERE group_id = $1 AND student_id = $2 AND left_at IS NULL", [id, user.id]) : null;
      if (!g || g.archived_at || !mine) return notFound("group_not_found");
      const ids = await all<{ student_id: string }>(this.db, "SELECT student_id FROM friend_group_members WHERE group_id = $1 AND left_at IS NULL", [id]);
      return { type, id, name: g.name, exam: g.exam_code, examId: g.exam_id, boards: asMeasures(g.boards), viewer: g.owner_id === user.id ? "owner" : "student", schoolId: null, memberIds: ids.map((r) => r.student_id) };
    }
    const c = await one<{ id: string; school_id: string; teacher_id: string; exam_id: string; exam_code: ExamId; name: string; boards: string[]; archived_at: Date | null }>(
      this.db,
      "SELECT c.id, c.school_id, c.teacher_id, c.exam_id, e.code AS exam_code, c.name, c.boards, c.archived_at FROM classes c JOIN exams e ON e.id = c.exam_id WHERE c.id = $1",
      [id],
    );
    if (!c || c.archived_at) return notFound("group_not_found");
    const member = await one<{ x: number }>(this.db, "SELECT 1 AS x FROM class_members WHERE class_id = $1 AND student_id = $2 AND left_at IS NULL", [id, user.id]);
    const teacher = c.teacher_id === user.id && schoolIdsFor(user, "teacher").includes(c.school_id);
    const admin = schoolIdsFor(user, "school_admin").includes(c.school_id);
    if (!member && !teacher && !admin) return notFound("group_not_found");
    const ids = await all<{ student_id: string }>(this.db, "SELECT m.student_id FROM class_members m JOIN users u ON u.id = m.student_id AND u.deleted_at IS NULL WHERE m.class_id = $1 AND m.left_at IS NULL", [id]);
    return {
      type,
      id,
      name: c.name,
      exam: c.exam_code,
      examId: c.exam_id,
      boards: asMeasures(c.boards),
      viewer: member ? "student" : teacher ? "teacher" : "staff",
      schoolId: c.school_id,
      memberIds: ids.map((r) => r.student_id),
    };
  }

  /** Teachers and admins only see people who share results with the school; students in the group see their peers. */
  private async visibleIds(scope: Scope): Promise<string[]> {
    if (scope.viewer === "teacher" || scope.viewer === "staff") return [...(await this.sharing.sharedWithSchool(scope.schoolId!, scope.memberIds))];
    return scope.memberIds;
  }

  /** Everything the student belongs to: school classes and friend groups. */
  async mine(student: AuthUser) {
    const classes = await all<{ id: string; name: string; exam: ExamId; school: string }>(
      this.db,
      `SELECT c.id, c.name, e.code AS exam, s.name AS school FROM class_members m JOIN classes c ON c.id = m.class_id AND c.archived_at IS NULL
       JOIN exams e ON e.id = c.exam_id JOIN schools s ON s.id = c.school_id WHERE m.student_id = $1 AND m.left_at IS NULL ORDER BY c.name`,
      [student.id],
    );
    const friends = await all<{ id: string; name: string; exam: ExamId; role: string; members: string }>(
      this.db,
      `SELECT g.id, g.name, e.code AS exam, m.role, (SELECT count(*) FROM friend_group_members x WHERE x.group_id = g.id AND x.left_at IS NULL) AS members
       FROM friend_group_members m JOIN friend_groups g ON g.id = m.group_id AND g.archived_at IS NULL JOIN exams e ON e.id = g.exam_id
       WHERE m.student_id = $1 AND m.left_at IS NULL ORDER BY g.name`,
      [student.id],
    );
    return {
      groups: [
        ...classes.map((c) => ({ type: "class" as const, id: c.id, name: c.name, exam: c.exam, school: c.school })),
        ...friends.map((g) => ({ type: "friends" as const, id: g.id, name: g.name, exam: g.exam, owner: g.role === "owner", members: Number(g.members) })),
      ],
    };
  }

  // ------------------------------------------------------------ boards

  /** Group admins (the class teacher, the friend group owner) choose which boards the group shows. */
  async setBoards(user: AuthUser, type: ScopeType, id: string, boards: LeaderboardMeasure[]) {
    const scope = await this.scope(user, type, id);
    if (scope.viewer !== "owner" && scope.viewer !== "teacher") return forbidden("Only the group's admin can choose the boards.");
    const chosen = [...new Set(boards)];
    if (chosen.length === 0) return badRequest("boards_required", "Show at least one board.");
    await this.db.query(type === "friends" ? "UPDATE friend_groups SET boards = $2::text[] WHERE id = $1" : "UPDATE classes SET boards = $2::text[] WHERE id = $1", [id, chosen]);
    return { boards: chosen };
  }

  async leaderboard(user: AuthUser, type: ScopeType, id: string, measure: LeaderboardMeasure, period: LeaderboardPeriod) {
    const scope = await this.scope(user, type, id);
    if (!scope.boards.includes(measure)) return badRequest("board_off", `This group does not show the ${measure} board. It shows: ${scope.boards.join(", ")}.`);
    const ids = await this.visibleIds(scope);
    const b = await this.boards.board({ examCode: scope.exam, measure, period, ids, viewerId: scope.viewer === "student" || scope.viewer === "owner" ? user.id : undefined });
    return { group: { type, id, name: scope.name }, enabledBoards: scope.boards, ...b };
  }

  /** The school board exists only for schools with a licence: pupils who hold a seat and share with the school. */
  async schoolBoard(user: AuthUser, measure: LeaderboardMeasure, period: LeaderboardPeriod, exam: ExamId, schoolId?: string) {
    const staffSchools = [...new Set([...schoolIdsFor(user, "school_admin"), ...schoolIdsFor(user, "teacher")])];
    let school = schoolId ?? null;
    const isStudent = user.roles.some((r) => r.role === "student");
    if (isStudent) {
      const seat = await one<{ school_id: string }>(
        this.db,
        "SELECT l.school_id FROM licence_seats ls JOIN school_licences l ON l.id = ls.licence_id WHERE ls.student_id = $1 AND ls.released_at IS NULL",
        [user.id],
      );
      if (!seat) return forbidden("The school board is for students whose school has a licence with A1 Squad.");
      school = seat.school_id;
    } else {
      if (!school && staffSchools.length === 1) school = staffSchools[0]!;
      if (!school || !staffSchools.includes(school)) return forbidden("You are not verified for that school.");
    }
    const ids = await this.sharing.allSharedAt(school!);
    if (isStudent && !ids.includes(user.id)) return forbidden("To be on your school's board, you (or your parent) must agree to share your results with the school.");
    const b = await this.boards.board({ examCode: exam, measure, period, ids, viewerId: isStudent ? user.id : undefined });
    return { scope: "school", ...b };
  }

  async nationalBoard(user: AuthUser, measure: LeaderboardMeasure, period: LeaderboardPeriod, exam: ExamId) {
    return { scope: "national", ...(await this.boards.board({ examCode: exam, measure, period, ids: null, viewerId: user.id })) };
  }

  // ------------------------------------------------------------ goals

  /** A group goal: the whole group answers N questions (first attempts) between two dates. */
  async createGoal(user: AuthUser, type: ScopeType, id: string, input: { title: string; targetQuestions: number; startsOn?: string; endsOn: string }) {
    const scope = await this.scope(user, type, id);
    if (scope.viewer !== "owner" && scope.viewer !== "teacher") return forbidden("Only the group's admin can set a goal.");
    const today = lagosDay(this.clock.now());
    const starts = input.startsOn ?? today;
    if (input.endsOn < starts) return badRequest("dates_invalid", "The goal must end on or after the day it starts.");
    if (input.endsOn < today) return badRequest("dates_invalid", "Choose an end date that has not passed.");
    const row = await one<{ id: string }>(
      this.db,
      "INSERT INTO group_goals (scope_type, scope_id, title, target_questions, starts_on, ends_on, created_by) VALUES ($1,$2,$3,$4,$5::date,$6::date,$7) RETURNING id",
      [type, id, input.title.trim(), input.targetQuestions, starts, input.endsOn, user.id],
    );
    return this.goalView(scope, row!.id);
  }

  async cancelGoal(user: AuthUser, type: ScopeType, id: string, goalId: string) {
    const scope = await this.scope(user, type, id);
    if (scope.viewer !== "owner" && scope.viewer !== "teacher") return forbidden("Only the group's admin can cancel a goal.");
    const r = await this.db.query("UPDATE group_goals SET cancelled_at = coalesce(cancelled_at, $4) WHERE id = $1 AND scope_type = $2 AND scope_id = $3 RETURNING 1 AS x", [goalId, type, id, this.clock.now()]);
    if (r.rows.length === 0) return notFound("goal_not_found");
    return { cancelled: true };
  }

  private async goalView(scope: Scope, goalId: string) {
    const g = (await one<{ id: string; title: string; target_questions: number; starts_on: Date | string; ends_on: Date | string; cancelled_at: Date | null }>(
      this.db,
      "SELECT id, title, target_questions, starts_on, ends_on, cancelled_at FROM group_goals WHERE id = $1",
      [goalId],
    ))!;
    const from = dayString(g.starts_on);
    const to = dayString(g.ends_on);
    // for a teacher or admin the count covers only students who share results; for the group's own members it is everyone
    const ids = await this.visibleIds(scope);
    const done = ids.length === 0 ? 0 : await this.firstAttemptCount(ids, from, to);
    return {
      id: g.id,
      title: g.title,
      startsOn: from,
      endsOn: to,
      cancelled: g.cancelled_at !== null,
      members: ids.length,
      ...goalProgress(done, g.target_questions),
    };
  }

  private async firstAttemptCount(ids: string[], fromDay: string, toDayInclusive: string): Promise<number> {
    const r = await one<{ n: string }>(
      this.db,
      `SELECT count(*)::text AS n FROM attempts a
       WHERE a.student_id = ANY($1::uuid[]) AND a.server_validated
         AND (a.created_at AT TIME ZONE 'Africa/Lagos')::date BETWEEN $2::date AND $3::date
         AND a.id = (SELECT min(x.id) FROM attempts x WHERE x.student_id = a.student_id AND x.question_id = a.question_id)`,
      [ids, fromDay, toDayInclusive],
    );
    return Number(r!.n);
  }

  async goals(user: AuthUser, type: ScopeType, id: string) {
    const scope = await this.scope(user, type, id);
    const list = await all<{ id: string }>(this.db, "SELECT id FROM group_goals WHERE scope_type = $1 AND scope_id = $2 ORDER BY ends_on DESC, created_at DESC LIMIT 20", [type, id]);
    const out = [];
    for (const g of list) out.push(await this.goalView(scope, g.id));
    return { goals: out };
  }

  // ------------------------------------------------------------ friend challenges

  /** The group's owner sets a question set everyone takes by a deadline. (A teacher does the same with a class assignment of kind "challenge".) */
  async createChallenge(student: AuthUser, groupId: string, input: { title: string; subject: string; topicId?: string; count: number; dueAt: Date }) {
    const scope = await this.scope(student, "friends", groupId);
    if (scope.viewer !== "owner") return forbidden("Only the person who made the group can set a challenge.");
    const now = this.clock.now();
    if (input.dueAt <= now) return badRequest("due_in_past", "Choose a deadline in the future.");
    if (input.dueAt.getTime() > now.getTime() + 30 * DAY) return badRequest("due_too_far", "Choose a deadline within 30 days.");
    const subject = await one<{ code: string }>(this.db, "SELECT code FROM subjects WHERE code = $1", [input.subject]);
    if (!subject) return badRequest("subject_invalid", `${input.subject} is not a subject.`);
    const chosen = await pickQuestionSet(this.db, { examId: scope.examId, subject: input.subject, topicId: input.topicId, count: input.count });
    const row = await one<{ id: string }>(
      this.db,
      `INSERT INTO friend_challenges (group_id, title, subject, topic_id, question_ids, due_at, created_by) VALUES ($1,$2,$3,$4,$5::uuid[],$6,$7) RETURNING id`,
      [groupId, input.title.trim(), input.subject, input.topicId ?? null, chosen, input.dueAt, student.id],
    );
    return { id: row!.id, questions: chosen.length, dueAt: input.dueAt };
  }

  async cancelChallenge(student: AuthUser, groupId: string, challengeId: string) {
    const scope = await this.scope(student, "friends", groupId);
    if (scope.viewer !== "owner") return forbidden("Only the person who made the group can cancel a challenge.");
    const r = await this.db.query("UPDATE friend_challenges SET cancelled_at = coalesce(cancelled_at, $3) WHERE id = $1 AND group_id = $2 RETURNING 1 AS x", [challengeId, groupId, this.clock.now()]);
    if (r.rows.length === 0) return notFound("challenge_not_found");
    return { cancelled: true };
  }

  async challenges(student: AuthUser, groupId: string) {
    const scope = await this.scope(student, "friends", groupId);
    const list = await all<{ id: string; title: string; subject: string; questions: number; due_at: Date; cancelled_at: Date | null }>(
      this.db,
      "SELECT id, title, subject, cardinality(question_ids) AS questions, due_at, cancelled_at FROM friend_challenges WHERE group_id = $1 ORDER BY due_at DESC LIMIT 20",
      [groupId],
    );
    const now = this.clock.now();
    const scores = list.length ? await this.challengeScores(list.map((c) => c.id), scope.memberIds) : [];
    return {
      challenges: list.map((c) => {
        const mine = scores.find((s) => s.challengeId === c.id && s.studentId === student.id);
        const finished = scores.filter((s) => s.challengeId === c.id).length;
        return {
          id: c.id,
          title: c.title,
          subject: c.subject,
          questions: c.questions,
          dueAt: c.due_at,
          cancelled: c.cancelled_at !== null,
          status: c.cancelled_at ? "cancelled" : mine ? "done" : c.due_at <= now ? "closed" : "todo",
          myPercent: mine?.percent ?? null,
          finished,
          members: scope.memberIds.length,
        };
      }),
    };
  }

  async startChallenge(student: AuthUser, challengeId: string) {
    this.requireActive(student);
    const c = await one<{ id: string; question_ids: string[]; due_at: Date; cancelled_at: Date | null; exam_code: ExamId }>(
      this.db,
      `SELECT c.id, c.question_ids, c.due_at, c.cancelled_at, e.code AS exam_code FROM friend_challenges c
       JOIN friend_groups g ON g.id = c.group_id AND g.archived_at IS NULL JOIN exams e ON e.id = g.exam_id
       JOIN friend_group_members m ON m.group_id = g.id AND m.student_id = $2 AND m.left_at IS NULL WHERE c.id = $1`,
      [challengeId, student.id],
    );
    if (!c || c.cancelled_at) return notFound("challenge_not_found");
    if (c.due_at <= this.clock.now()) return conflict("challenge_closed", "This challenge has closed.");
    return this.sessions.start(student, { kind: "drill", exam: c.exam_code, purpose: "assignment", questionIds: c.question_ids, friendChallengeId: c.id });
  }

  /** Each member's best finished attempt, by questions right. */
  private async challengeScores(challengeIds: string[], studentIds: string[]) {
    if (studentIds.length === 0) return [];
    const rows = await all<{ challenge_id: string; student_id: string; nickname: string; correct: string; total: string }>(
      this.db,
      `SELECT DISTINCT ON (s.friend_challenge_id, s.student_id) s.friend_challenge_id AS challenge_id, s.student_id, u.nickname,
              (SELECT count(*) FROM attempts a WHERE a.session_id = s.id AND a.correct) AS correct,
              (SELECT count(*) FROM session_questions q WHERE q.session_id = s.id) AS total
       FROM exam_sessions s JOIN users u ON u.id = s.student_id
       WHERE s.friend_challenge_id = ANY($1::uuid[]) AND s.student_id = ANY($2::uuid[]) AND s.status IN ('submitted','auto_submitted')
       ORDER BY s.friend_challenge_id, s.student_id, (SELECT count(*) FROM attempts a WHERE a.session_id = s.id AND a.correct) DESC, s.submitted_at`,
      [challengeIds, studentIds],
    );
    return rows.map((r) => ({ challengeId: r.challenge_id, studentId: r.student_id, nickname: r.nickname, correct: Number(r.correct), total: Number(r.total), percent: Number(r.total) === 0 ? 0 : Math.round((Number(r.correct) / Number(r.total)) * 100) }));
  }

  private rankScores(rows: { studentId: string; nickname: string; correct: number; total: number; percent: number }[], viewerId: string) {
    const sorted = [...rows].sort((a, b) => b.percent - a.percent || a.nickname.localeCompare(b.nickname));
    const out: { rank: number; nickname: string; correct: number; total: number; percent: number; you: boolean }[] = [];
    sorted.forEach((r, i) => {
      const prev = out[i - 1];
      out.push({ rank: prev && prev.percent === r.percent ? prev.rank : i + 1, nickname: r.nickname, correct: r.correct, total: r.total, percent: r.percent, you: r.studentId === viewerId });
    });
    return out;
  }

  /** The board for one friend challenge. Members only; it lists those who have finished. */
  async challengeBoard(student: AuthUser, groupId: string, challengeId: string) {
    const scope = await this.scope(student, "friends", groupId);
    const c = await one<{ id: string; title: string; due_at: Date }>(this.db, "SELECT id, title, due_at FROM friend_challenges WHERE id = $1 AND group_id = $2", [challengeId, groupId]);
    if (!c) return notFound("challenge_not_found");
    const rows = await this.challengeScores([challengeId], scope.memberIds);
    return { challenge: { id: c.id, title: c.title, dueAt: c.due_at }, finished: rows.length, members: scope.memberIds.length, entries: this.rankScores(rows, student.id) };
  }

  /** The board for a class challenge (a teacher's assignment of kind "challenge"): classmates see classmates; staff see only those who share results. */
  async classChallengeBoard(user: AuthUser, classId: string, assignmentId: string) {
    const scope = await this.scope(user, "class", classId);
    const a = await one<{ id: string; title: string; kind: string; due_at: Date }>(this.db, "SELECT id, title, kind, due_at FROM class_assignments WHERE id = $1 AND class_id = $2", [assignmentId, classId]);
    if (!a || a.kind !== "challenge") return notFound("challenge_not_found");
    const ids = await this.visibleIds(scope);
    const rows = ids.length
      ? await all<{ student_id: string; nickname: string; correct: string; total: string }>(
          this.db,
          `SELECT DISTINCT ON (s.student_id) s.student_id, u.nickname,
                  (SELECT count(*) FROM attempts x WHERE x.session_id = s.id AND x.correct) AS correct,
                  (SELECT count(*) FROM session_questions q WHERE q.session_id = s.id) AS total
           FROM exam_sessions s JOIN users u ON u.id = s.student_id
           WHERE s.assignment_id = $1 AND s.student_id = ANY($2::uuid[]) AND s.status IN ('submitted','auto_submitted')
           ORDER BY s.student_id, (SELECT count(*) FROM attempts x WHERE x.session_id = s.id AND x.correct) DESC, s.submitted_at`,
          [assignmentId, ids],
        )
      : [];
    const scored = rows.map((r) => ({ studentId: r.student_id, nickname: r.nickname, correct: Number(r.correct), total: Number(r.total), percent: Number(r.total) === 0 ? 0 : Math.round((Number(r.correct) / Number(r.total)) * 100) }));
    return { challenge: { id: a.id, title: a.title, dueAt: a.due_at }, finished: scored.length, members: ids.length, entries: this.rankScores(scored, user.id) };
  }
}
