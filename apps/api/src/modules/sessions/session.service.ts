import { AnalyticsService } from "../analytics/analytics.service";
import { Inject, Injectable } from "@nestjs/common";
import {
  AnswerKeyItem,
  Candidate,
  DIAGNOSTIC_DIFFICULTY_MIX,
  ExamConfig,
  ExamId,
  MOCK_DIFFICULTY_MIX,
  MockResult,
  QuestionTelemetry,
  SUBMIT_GRACE_SECONDS,
  SubjectResult,
  TopicLoss,
  difficultyAdjusted,
  addLagosDays,
  diagnosticCount,
  drillQuota,
  explain,
  lagosDay,
  lagosDayStart,
  lagosMonthStart,
  mockQuota,
  optionOrder,
  questionOrder,
  scoreDiagnostic,
  scoreMock,
  selectQuestions,
  sittingTimeLimitMinutes,
  timeManagement,
  validateSubjectSelection,
} from "@a1/core";
import { randomBytes } from "node:crypto";
import { DB, Db, all, one } from "../../db/db";
import { AuthUser } from "../../common/auth";
import { badRequest, conflict, fail, forbidden, isUniqueViolation, notFound } from "../../common/errors";
import { CLOCK, Clock } from "../../common/platform";
import { Edition, ExamCatalog } from "../exams/exam-catalog.service";
import { EntitlementService } from "../billing/entitlement.service";
import { PracticeLedger } from "../practice/practice-ledger.service";
import { XpService } from "../practice/xp.service";

export type SessionKind = "diagnostic" | "full_mock" | "drill";

export interface StartInput {
  kind: SessionKind;
  exam: ExamId;
  subjects?: string[];
  topicId?: string;
  count?: number;
  supervised?: boolean;
  classSessionId?: string;
  /** Why a drill was started. Revenge and mistake rounds serve exactly the questions in `questionIds`. */
  purpose?: Purpose;
  questionIds?: string[];
  plan?: { id: string; item: number };
  /** Set only by the class assignment flow: the assignment this drill answers. */
  assignmentId?: string;
  /** Set only by the friend-group challenge flow. */
  friendChallengeId?: string;
}

export type Purpose = "practice" | "plan" | "revenge" | "mistakes" | "assignment";

export interface AnswerInput {
  questionId: string;
  /** Position the student tapped (0-based, in the order shown). null clears the answer. */
  selectedPosition: number | null;
  /** Increases with every save from the device; stale, late-arriving saves are ignored. */
  clientSeq: number;
  timeSpentMs?: number;
  changes?: number;
  flagged?: boolean;
}

export interface SessionRow {
  id: string;
  student_id: string;
  exam_edition_id: string;
  kind: SessionKind;
  subjects: string[];
  topic_id: string | null;
  status: "in_progress" | "submitted" | "auto_submitted" | "abandoned";
  seed: string;
  supervised: boolean;
  class_session_id: string | null;
  question_count: number;
  short: boolean;
  time_limit_seconds: number | null;
  started_at: Date;
  deadline_at: Date | null;
  submitted_at: Date | null;
  paused_at: Date | null;
  pause_count: number;
  hints_used: number;
  purpose: Purpose;
  daily_plan_id: string | null;
  plan_item: number | null;
}

interface KeyRow {
  position: number;
  question_id: string;
  subject: string;
  topic_id: string;
  option_order: number[];
  correct_index: number;
  option_count: number;
  difficulty: number;
  stem: string;
  options: string[];
}

interface StoredAnswer {
  question_id: string;
  selected_option: number | null;
  selected_position: number | null;
  client_seq: number;
  time_spent_ms: number | null;
  change_count: number;
  flagged: boolean;
}

const GRACE_MS = SUBMIT_GRACE_SECONDS * 1000;
const DAY_MS = 86_400_000;

@Injectable()
export class SessionService {
  constructor(
    @Inject(DB) private db: Db,
    @Inject(CLOCK) private clock: Clock,
    @Inject(ExamCatalog) private catalog: ExamCatalog,
    @Inject(EntitlementService) private ent: EntitlementService,
    @Inject(PracticeLedger) private ledger: PracticeLedger,
    @Inject(XpService) private xp: XpService,
    @Inject(AnalyticsService) private analytics: AnalyticsService,
  ) {}

  // ------------------------------------------------------------ availability

  private async unseenCounts(examId: string, subjects: string[], studentId: string, db: Db) {
    const rows = await all<{ subject: string; n: string }>(
      db,
      `SELECT v.subject, count(*)::text AS n FROM question_versions v JOIN question_exams qe ON qe.question_version_id = v.id
       WHERE v.status = 'approved' AND qe.exam_id = $1 AND v.subject = ANY($2::text[])
         AND NOT EXISTS (SELECT 1 FROM session_questions sq JOIN exam_sessions s ON s.id = sq.session_id WHERE s.student_id = $3 AND sq.question_id = v.question_id)
       GROUP BY v.subject`,
      [examId, subjects, studentId],
    );
    return new Map(rows.map((r) => [r.subject, Number(r.n)]));
  }

  /** What the student can start right now, per subject. Lets the app offer honest choices instead of failing. */
  async availability(student: AuthUser, examCode: ExamId, subjects?: string[]) {
    const edition = await this.catalog.getActive(examCode);
    const chosen = subjects?.length ? subjects : await this.chosenSubjects(student.id, edition);
    const cfg = edition.config;
    const counts = await this.unseenCounts(edition.examId, chosen, student.id, this.db);
    const fraction = (cfg as ExamConfig & { diagnosticFraction?: number }).diagnosticFraction ?? 0.25;
    const rows = chosen.map((code) => {
      const sub = cfg.subjects.find((s) => s.code === code);
      const full = sub?.questionCount ?? 0;
      const available = counts.get(code) ?? 0;
      return { subject: code, fullNeeded: full, diagnosticNeeded: diagnosticCount(full, fraction), unseenAvailable: available, fullMockReady: full > 0 && available >= full };
    });
    const selectionProblems = validateSubjectSelection(cfg, chosen);
    const plan = await this.ent.planFor(student.id, edition.examId);
    const limits = await this.ent.limits();
    const now = this.clock.now();
    const drill = drillQuota(plan, await this.answeredToday(student.id, now), limits);
    const mock = mockQuota(plan, await this.mocksThisMonth(student.id, edition.examId, now), limits);
    return {
      exam: examCode,
      plan,
      quota: { drillQuestionsRemainingToday: drill.remaining, fullMocksRemainingThisMonth: mock.remaining },
      subjects: rows,
      selectionProblems,
      fullMockAvailable: selectionProblems.length === 0 && rows.length > 0 && rows.every((r) => r.fullMockReady),
      fullMockAllowedByPlan: mock.allowed,
      diagnosticAvailable: rows.some((r) => r.unseenAvailable > 0),
    };
  }

  /** Practice questions the student has answered today (Lagos day) in ordinary drills: what the free daily limit counts. */
  async answeredToday(studentId: string, now: Date, db: Db = this.db): Promise<number> {
    const day = lagosDay(now);
    const r = await one<{ n: string }>(
      db,
      `SELECT count(*)::text AS n FROM attempts a JOIN exam_sessions s ON s.id = a.session_id
       WHERE a.student_id = $1 AND a.kind = 'drill' AND s.purpose IN ('practice','plan') AND a.created_at >= $2 AND a.created_at < $3`,
      [studentId, lagosDayStart(day), lagosDayStart(addLagosDays(day, 1))],
    );
    return Number(r!.n);
  }

  /** Full mocks started this Lagos month for this exam (abandoned ones do not count). */
  async mocksThisMonth(studentId: string, examId: string, now: Date, db: Db = this.db): Promise<number> {
    const r = await one<{ n: string }>(
      db,
      `SELECT count(*)::text AS n FROM exam_sessions s JOIN exam_editions ed ON ed.id = s.exam_edition_id
       WHERE s.student_id = $1 AND ed.exam_id = $2 AND s.kind = 'full_mock' AND NOT s.supervised AND s.status <> 'abandoned' AND s.started_at >= $3`,
      [studentId, examId, lagosMonthStart(now)],
    );
    return Number(r!.n);
  }

  private async chosenSubjects(studentId: string, edition: Edition): Promise<string[]> {
    const r = await one<{ subjects: string[] }>(this.db, "SELECT subjects FROM student_exams WHERE student_id = $1 AND exam_edition_id = $2", [studentId, edition.editionId]);
    return r?.subjects ?? [];
  }

  // ------------------------------------------------------------ start

  private async candidates(db: Db, examId: string, subject: string, studentId: string, topicId?: string): Promise<{ unseen: Candidate[]; seen: (Candidate & { lastServed: Date })[] }> {
    const rows = await all<{ question_id: string; vid: string; topic_id: string; subject: string; difficulty: number; last_served: Date | null }>(
      db,
      `SELECT v.question_id, v.id AS vid, v.topic_id, v.subject, v.difficulty,
              (SELECT max(s.started_at) FROM session_questions sq JOIN exam_sessions s ON s.id = sq.session_id WHERE s.student_id = $3 AND sq.question_id = v.question_id) AS last_served
       FROM question_versions v JOIN question_exams qe ON qe.question_version_id = v.id
       WHERE v.status = 'approved' AND qe.exam_id = $1 AND v.subject = $2 ${topicId ? "AND v.topic_id = $4" : ""}`,
      topicId ? [examId, subject, studentId, topicId] : [examId, subject, studentId],
    );
    const toC = (r: (typeof rows)[number]): Candidate => ({ questionId: r.question_id, versionId: r.vid, topicId: r.topic_id, subject: r.subject, difficulty: r.difficulty });
    return {
      unseen: rows.filter((r) => !r.last_served).map(toC),
      seen: rows.filter((r) => r.last_served).map((r) => ({ ...toC(r), lastServed: r.last_served! })),
    };
  }

  async start(student: AuthUser, input: StartInput) {
    if (student.status === "pending_consent" && input.kind !== "diagnostic") {
      return forbidden("Ask a parent or guardian to confirm your account first. Until then you can take the diagnostic.");
    }
    const edition = await this.catalog.getActive(input.exam);
    const cfg = edition.config;
    const now = this.clock.now();

    const purpose: Purpose = input.kind === "drill" ? input.purpose ?? (input.plan ? "plan" : "practice") : "practice";
    const explicit = input.kind === "drill" && (purpose === "revenge" || purpose === "mistakes" || purpose === "assignment") ? input.questionIds ?? [] : null;
    if (explicit && explicit.length === 0) return fail(409, "nothing_to_review", "There is nothing waiting for you here right now.");
    if (purpose === "revenge") await this.ent.require(student.id, "revenge_rounds", edition.examId);
    if (purpose === "mistakes") await this.ent.require(student.id, "mistake_bank", edition.examId);

    // free-plan limits: practice questions per Lagos day, and full mocks per Lagos month
    const plan = await this.ent.planFor(student.id, edition.examId);
    const limits = await this.ent.limits();
    let drillCap: number | null = null;
    if (input.kind === "drill" && !explicit) {
      const q = drillQuota(plan, await this.answeredToday(student.id, now), limits);
      if (!q.allowed) return fail(402, "daily_limit_reached", "You have used today's free practice questions. They refresh tomorrow, or unlock unlimited practice.", { limit: limits[plan].dailyDrillQuestions, resetsAt: lagosDayStart(addLagosDays(lagosDay(now), 1)) });
      drillCap = q.remaining;
    }
    // a teacher-run supervised sitting never uses up the student's own free monthly mock
    if (input.kind === "full_mock" && !input.supervised) {
      const q = mockQuota(plan, await this.mocksThisMonth(student.id, edition.examId, now), limits);
      if (!q.allowed) return fail(402, "monthly_limit_reached", "You have used this month's free full mock. It refreshes next month, or unlock unlimited mocks.", { limit: limits[plan].mocksPerMonth });
    }

    let subjects: string[];
    if (explicit) {
      subjects = [];
    } else if (input.kind === "drill") {
      if (!input.subjects || input.subjects.length !== 1) return badRequest("one_subject", "Choose one subject for a practice drill.");
      subjects = input.subjects;
      if (!cfg.subjects.some((s) => s.code === subjects[0])) return badRequest("subject_invalid", `${subjects[0]} is not part of ${input.exam}.`);
    } else {
      subjects = input.subjects?.length ? input.subjects : await this.chosenSubjects(student.id, edition);
      const problems = validateSubjectSelection(cfg, subjects);
      if (problems.length) return badRequest("subjects_invalid", problems.join(" "), { problems });
    }

    const existing = await one<{ id: string }>(this.db, "SELECT id FROM exam_sessions WHERE student_id = $1 AND status = 'in_progress' AND kind IN ('diagnostic','full_mock')", [student.id]);
    if (existing && input.kind !== "drill") return fail(409, "session_in_progress", "You already have a test in progress. Finish it or leave it first.", { sessionId: existing.id });

    const seed = randomBytes(16).toString("hex");
    const fraction = (cfg as ExamConfig & { diagnosticFraction?: number }).diagnosticFraction ?? 0.25;

    try {
      const sessionId = await this.db.tx(async (tx) => {
        // an unfinished drill is closed when a new one starts
        await tx.query("UPDATE exam_sessions SET status = 'abandoned' WHERE student_id = $1 AND kind = 'drill' AND status = 'in_progress'", [student.id]);

        const picked: { subject: string; chosen: Candidate[]; target: number }[] = [];
        const shortages: { subject: string; needed: number; available: number }[] = [];
        if (explicit) {
          // revenge and mistake rounds serve exactly these questions (current approved wording), freshly shuffled
          const found = await all<{ question_id: string; vid: string; topic_id: string; subject: string; difficulty: number }>(
            tx,
            `SELECT DISTINCT ON (v.question_id) v.question_id, v.id AS vid, v.topic_id, v.subject, v.difficulty
             FROM question_versions v JOIN question_exams qe ON qe.question_version_id = v.id
             WHERE v.status = 'approved' AND qe.exam_id = $1 AND v.question_id = ANY($2::uuid[]) ORDER BY v.question_id, v.version DESC`,
            [edition.examId, explicit],
          );
          const bySubject = new Map<string, Candidate[]>();
          for (const r of found) bySubject.set(r.subject, [...(bySubject.get(r.subject) ?? []), { questionId: r.question_id, versionId: r.vid, topicId: r.topic_id, subject: r.subject, difficulty: r.difficulty }]);
          for (const [subject, chosen] of bySubject) picked.push({ subject, chosen, target: chosen.length });
          subjects = [...bySubject.keys()];
        }
        for (const subject of explicit ? [] : subjects) {
          const sub = cfg.subjects.find((s) => s.code === subject)!;
          const asked = Math.min(30, Math.max(5, input.count ?? 10));
          const target = input.kind === "full_mock" ? sub.questionCount : input.kind === "diagnostic" ? diagnosticCount(sub.questionCount, fraction) : drillCap === null ? asked : Math.min(asked, drillCap);
          const pool = await this.candidates(tx, edition.examId, subject, student.id, input.topicId);
          let chosen = selectQuestions(pool.unseen, target, `${seed}|${subject}`, { difficultyMix: input.kind === "diagnostic" ? DIAGNOSTIC_DIFFICULTY_MIX : MOCK_DIFFICULTY_MIX });
          if (input.kind === "drill" && chosen.length < target) {
            // drills may top up with questions seen before, least recently served first
            const older = [...pool.seen].sort((a, b) => a.lastServed.getTime() - b.lastServed.getTime()).slice(0, target - chosen.length);
            chosen = [...chosen, ...older];
          }
          if (input.kind === "full_mock" && chosen.length < target) shortages.push({ subject, needed: target, available: chosen.length });
          picked.push({ subject, chosen, target });
        }
        if (shortages.length) {
          return fail(409, "not_enough_questions", "There are not enough new questions yet for a full mock in these subjects. Try a diagnostic or a practice drill.", { shortages });
        }
        const withContent = picked.filter((p) => p.chosen.length > 0);
        if (withContent.length === 0) return fail(409, "no_content", "There are no questions ready for this yet. Please check back soon.");
        const short = input.kind !== "drill" && picked.some((p) => p.chosen.length < p.target);
        const used = input.kind === "full_mock" ? subjects : withContent.map((p) => p.subject);

        const total = withContent.reduce((s, p) => s + p.chosen.length, 0);
        let limit: number | null = null;
        if (input.kind === "full_mock") limit = sittingTimeLimitMinutes(cfg, subjects.length) * 60;
        if (input.kind === "diagnostic") {
          const fullTotal = used.reduce((s, c) => s + cfg.subjects.find((x) => x.code === c)!.questionCount, 0);
          const fullMinutes = sittingTimeLimitMinutes(cfg, used.length);
          limit = Math.max(300, Math.round(((fullMinutes * 60) / fullTotal) * total));
        }
        const deadline = limit ? new Date(now.getTime() + limit * 1000) : null;

        const s = await one<{ id: string }>(
          tx,
          `INSERT INTO exam_sessions (student_id, exam_edition_id, kind, subjects, topic_id, seed, supervised, class_session_id, question_count, short, time_limit_seconds, started_at, deadline_at, last_seen_at, purpose, daily_plan_id, plan_item, assignment_id, friend_challenge_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$12,$14,$15,$16,$17,$18) RETURNING id`,
          [student.id, edition.editionId, input.kind, used, input.topicId ?? null, seed, input.supervised ?? false, input.classSessionId ?? null, total, short, limit, now, deadline, purpose, input.plan?.id ?? null, input.plan?.item ?? null, input.assignmentId ?? null, input.friendChallengeId ?? null],
        );

        let position = 1;
        for (const p of withContent) {
          const ids = questionOrder(seed, p.subject, p.chosen.map((c) => c.questionId));
          for (const qid of ids) {
            const c = p.chosen.find((x) => x.questionId === qid)!;
            const n = (await one<{ n: number }>(tx, "SELECT jsonb_array_length(options) AS n FROM question_versions WHERE id = $1", [c.versionId]))!.n;
            await tx.query(
              "INSERT INTO session_questions (session_id, position, question_id, question_version_id, subject, topic_id, option_order) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)",
              [s!.id, position++, qid, c.versionId, p.subject, c.topicId, JSON.stringify(optionOrder(seed, qid, n))],
            );
          }
        }
        return s!.id;
      });
      return this.get(student, sessionId);
    } catch (e) {
      if (isUniqueViolation(e, "one_unfinished_mock_uq")) return conflict("session_in_progress", "You already have a test in progress.");
      throw e;
    }
  }

  // ------------------------------------------------------------ reading

  private async loadOwned(db: Db, student: AuthUser, id: string, lock = false): Promise<SessionRow> {
    const s = await one<SessionRow>(db, `SELECT * FROM exam_sessions WHERE id = $1 AND student_id = $2 ${lock ? "FOR UPDATE" : ""}`, [id, student.id]);
    return s ?? notFound("session_not_found");
  }

  private remainingSeconds(s: SessionRow, now: Date): number | null {
    if (!s.deadline_at) return null;
    const at = s.paused_at ?? now;
    return Math.max(0, Math.ceil((s.deadline_at.getTime() - at.getTime()) / 1000));
  }

  /** The paper as the student sees it. Never contains the answer key. */
  async get(student: AuthUser, id: string) {
    let s = await this.loadOwned(this.db, student, id);
    const now = this.clock.now();
    if (s.status === "in_progress" && this.isExpired(s, now)) {
      await this.db.tx((tx) => this.finaliseIfDue(tx, student, id, now));
      s = await this.loadOwned(this.db, student, id);
    }
    await this.db.query("UPDATE exam_sessions SET last_seen_at = $2 WHERE id = $1 AND status = 'in_progress'", [id, now]);
    const edition = await this.catalog.getByEditionId(s.exam_edition_id);
    const base = {
      id: s.id,
      kind: s.kind,
      exam: edition.config.id,
      subjects: s.subjects,
      status: s.status,
      supervised: s.supervised,
      questionCount: s.question_count,
      short: s.short,
      startedAt: s.started_at,
      deadlineAt: s.deadline_at,
      serverNow: now,
      remainingSeconds: this.remainingSeconds(s, now),
      paused: s.paused_at !== null,
    };
    if (s.status !== "in_progress") return { session: base, resultAvailable: s.status !== "abandoned" };

    const rows = await this.keyRows(this.db, id);
    const answers = await all<StoredAnswer>(this.db, "SELECT question_id, selected_option, selected_position, client_seq, time_spent_ms, change_count, flagged FROM session_answers WHERE session_id = $1", [id]);
    return {
      session: base,
      questions: rows.map((r) => ({
        id: r.question_id,
        position: r.position,
        subject: r.subject,
        stem: r.stem,
        options: r.option_order.map((i) => r.options[i]!),
        imageUrls: [] as string[],
      })),
      answers: answers.map((a) => ({ questionId: a.question_id, selectedPosition: a.selected_position, flagged: a.flagged, clientSeq: a.client_seq })),
    };
  }

  private async keyRows(db: Db, sessionId: string): Promise<KeyRow[]> {
    return all<KeyRow>(
      db,
      `SELECT sq.position, sq.question_id, sq.subject, sq.topic_id, sq.option_order, v.correct_index, jsonb_array_length(v.options)::int AS option_count, v.difficulty, v.stem, v.options
       FROM session_questions sq JOIN question_versions v ON v.id = sq.question_version_id WHERE sq.session_id = $1 ORDER BY sq.position`,
      [sessionId],
    );
  }

  private isExpired(s: SessionRow, now: Date): boolean {
    return s.kind !== "drill" && s.deadline_at !== null && s.paused_at === null && now.getTime() > s.deadline_at.getTime() + GRACE_MS;
  }

  // ------------------------------------------------------------ answers (autosave)

  async saveAnswers(student: AuthUser, id: string, answers: AnswerInput[]) {
    const now = this.clock.now();
    const outcome = await this.db.tx(async (tx) => {
      const s = await this.loadOwned(tx, student, id, true);
      if (s.status !== "in_progress") return { closed: true as const };
      if (this.isExpired(s, now)) {
        await this.finaliseIfDue(tx, student, id, now);
        return { closed: true as const };
      }
      if (s.paused_at) return fail(409, "paused", "The test is paused. Resume it to keep answering.");

      const rows = new Map((await this.keyRows(tx, id)).map((r) => [r.question_id, r]));
      let saved = 0;
      let ignored = 0;
      const feedback: { questionId: string; correct: boolean; correctPosition: number; explanation: ReturnType<typeof explain>; xp: number }[] = [];
      const locked: string[] = [];
      let fullAllowed: boolean | undefined;

      for (const a of answers) {
        const q = rows.get(a.questionId);
        if (!q) return badRequest("question_not_in_session", "That question is not part of this test.");
        if (a.selectedPosition !== null && (!Number.isInteger(a.selectedPosition) || a.selectedPosition < 0 || a.selectedPosition >= q.option_count)) return badRequest("option_invalid", "That option does not exist.");
        const original = a.selectedPosition === null ? null : q.option_order[a.selectedPosition]!;

        const current = await one<StoredAnswer>(tx, "SELECT * FROM session_answers WHERE session_id = $1 AND question_id = $2", [id, a.questionId]);
        if (current && a.clientSeq <= current.client_seq) {
          ignored++;
          continue;
        }
        if (s.kind === "drill") {
          const done = await one(tx, "SELECT 1 FROM attempts WHERE session_id = $1 AND question_id = $2", [id, a.questionId]);
          if (done) {
            locked.push(a.questionId);
            continue;
          }
        }
        await tx.query(
          `INSERT INTO session_answers (session_id, question_id, selected_option, selected_position, client_seq, time_spent_ms, change_count, flagged, first_answered_at, answered_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9)
           ON CONFLICT (session_id, question_id) DO UPDATE SET
             selected_option = EXCLUDED.selected_option, selected_position = EXCLUDED.selected_position, client_seq = EXCLUDED.client_seq,
             time_spent_ms = GREATEST(COALESCE(session_answers.time_spent_ms, 0), COALESCE(EXCLUDED.time_spent_ms, 0)),
             change_count = GREATEST(session_answers.change_count, EXCLUDED.change_count), flagged = EXCLUDED.flagged,
             first_answered_at = COALESCE(session_answers.first_answered_at, EXCLUDED.first_answered_at), answered_at = EXCLUDED.answered_at`,
          [id, a.questionId, original, a.selectedPosition, a.clientSeq, a.timeSpentMs ?? null, a.changes ?? 0, a.flagged ?? false, original === null ? null : now],
        );
        saved++;

        if (s.kind === "drill" && original !== null) {
          const correct = original === q.correct_index;
          const { xp } = await this.insertAttempt(tx, { s, q, original, correct, timeSpentMs: a.timeSpentMs ?? null, now });
          fullAllowed ??= await this.fullExplanations(tx, s);
          const src = await one<{ worked_solution: string | null; option_explanations: (string | null)[] | null }>(
            tx,
            "SELECT v.worked_solution, v.option_explanations FROM session_questions sq JOIN question_versions v ON v.id = sq.question_version_id WHERE sq.session_id = $1 AND sq.question_id = $2",
            [id, a.questionId],
          );
          const explanation = explain({ workedSolution: src?.worked_solution, optionExplanations: src?.option_explanations, correctIndex: q.correct_index }, original, fullAllowed);
          feedback.push({ questionId: a.questionId, correct, correctPosition: q.option_order.indexOf(q.correct_index), explanation, xp });
        }
      }
      await tx.query("UPDATE exam_sessions SET last_seen_at = $2 WHERE id = $1", [id, now]);
      return { closed: false as const, saved, ignored, feedback, locked, remainingSeconds: this.remainingSeconds(s, now) };
    });
    if (outcome.closed) return fail(409, "session_closed", "This test has finished. See your result.", { sessionId: id });
    return { ...outcome, closed: undefined, serverNow: now };
  }

  /** Whether this student's plan includes the full worked solution and wrong-option explanations. */
  private async fullExplanations(tx: Db, s: SessionRow): Promise<boolean> {
    const edition = await this.catalog.getByEditionId(s.exam_edition_id, tx);
    return this.ent.can(s.student_id, "full_explanations", edition.examId, tx);
  }

  /** Records the attempt and everything that follows from it (mistake bank, revenge schedule, XP) in the same transaction. */
  private async insertAttempt(tx: Db, p: { s: SessionRow; q: KeyRow; original: number; correct: boolean; timeSpentMs: number | null; now: Date }): Promise<{ xp: number }> {
    const versionId = (await one<{ question_version_id: string }>(tx, "SELECT question_version_id FROM session_questions WHERE session_id = $1 AND question_id = $2", [p.s.id, p.q.question_id]))!.question_version_id;
    const inserted = await tx.query<{ id: string }>(
      `INSERT INTO attempts (student_id, question_id, question_version_id, session_id, kind, subject, topic_id, selected_option, correct, time_spent_ms, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (session_id, question_id) DO NOTHING RETURNING id`,
      [p.s.student_id, p.q.question_id, versionId, p.s.id, p.s.kind, p.q.subject, p.q.topic_id, p.original, p.correct, p.timeSpentMs, p.now],
    );
    if (inserted.rows.length === 0) return { xp: 0 };
    return this.ledger.afterAttempt(tx, {
      attemptId: Number(inserted.rows[0]!.id),
      studentId: p.s.student_id,
      sessionId: p.s.id,
      sessionKind: p.s.kind,
      purpose: p.s.purpose,
      questionId: p.q.question_id,
      versionId,
      subject: p.q.subject,
      topicId: p.q.topic_id,
      selectedOption: p.original,
      correct: p.correct,
      at: p.now,
    });
  }

  /** Pause/resume. A mock that was ever paused no longer counts toward the predicted score. */
  async event(student: AuthUser, id: string, type: "pause" | "resume") {
    const now = this.clock.now();
    return this.db.tx(async (tx) => {
      const s = await this.loadOwned(tx, student, id, true);
      if (s.status !== "in_progress") return conflict("session_closed");
      if (s.kind === "drill") return { ok: true };
      if (type === "pause" && !s.paused_at) {
        if (this.isExpired(s, now)) return conflict("session_closed");
        await tx.query("UPDATE exam_sessions SET paused_at = $2, pause_count = pause_count + 1 WHERE id = $1", [id, now]);
      }
      if (type === "resume" && s.paused_at) {
        const extra = now.getTime() - s.paused_at.getTime();
        await tx.query("UPDATE exam_sessions SET paused_at = NULL, deadline_at = deadline_at + ($2 || ' milliseconds')::interval WHERE id = $1", [id, String(extra)]);
      }
      const after = await this.loadOwned(tx, student, id);
      return { ok: true, remainingSeconds: this.remainingSeconds(after, now), paused: after.paused_at !== null };
    });
  }

  async abandon(student: AuthUser, id: string) {
    const r = await this.db.query("UPDATE exam_sessions SET status = 'abandoned' WHERE id = $1 AND student_id = $2 AND status = 'in_progress' RETURNING id", [id, student.id]);
    if (r.rows.length === 0) return notFound("session_not_found");
    return { ok: true };
  }

  // ------------------------------------------------------------ submit and scoring

  async submit(student: AuthUser, id: string, finalAnswers?: AnswerInput[]) {
    const now = this.clock.now();
    const sessionBefore = await this.loadOwned(this.db, student, id);
    if (sessionBefore.status === "in_progress" && finalAnswers?.length && !this.isExpired(sessionBefore, now)) {
      // merge the last unsaved answers, using the same rules as autosave
      await this.saveAnswers(student, id, finalAnswers).catch((e) => {
        if ((e as { status?: number }).status !== 409) throw e;
      });
    }
    let finished = false;
    await this.db.tx(async (tx) => {
      const s = await this.loadOwned(tx, student, id, true);
      if (s.status !== "in_progress") return;
      // receipt time is the SERVER clock; a paused session is treated as resumed now
      const effective = s.paused_at ? { ...s, deadline_at: new Date(s.deadline_at!.getTime() + (now.getTime() - s.paused_at.getTime())) } : s;
      await this.finalise(tx, effective, now, false);
      finished = true;
    });
    if (finished) await this.trackFinished(sessionBefore.kind, student.id, false);
    return this.result(student, id);
  }

  /** Recorded after the transaction has committed, so a failure to record can never undo a submission. */
  private async trackFinished(kind: string, studentId: string, auto: boolean) {
    const event = kind === "diagnostic" ? "diagnostic_completed" : kind === "full_mock" ? "mock_completed" : "drill_completed";
    await this.analytics.track(event, studentId, { auto });
  }

  /** Sessions the device never submitted are scored from what was autosaved, as of the deadline. */
  private async finaliseIfDue(tx: Db, student: AuthUser, id: string, now: Date) {
    const s = await this.loadOwned(tx, student, id, true);
    if (s.status !== "in_progress" || !this.isExpired(s, now)) return;
    await this.finalise(tx, s, s.deadline_at!, true);
  }

  private async finalise(tx: Db, s: SessionRow, receivedAt: Date, auto: boolean) {
    const edition = await this.catalog.getByEditionId(s.exam_edition_id, tx);
    const rows = await this.keyRows(tx, s.id);
    const stored = await all<StoredAnswer>(tx, "SELECT question_id, selected_option, selected_position, client_seq, time_spent_ms, change_count, flagged FROM session_answers WHERE session_id = $1", [s.id]);
    const byQ = new Map(stored.map((a) => [a.question_id, a]));
    const key: AnswerKeyItem[] = rows.map((r) => ({ questionId: r.question_id, subject: r.subject, topicId: r.topic_id, correctOption: r.correct_index, optionCount: r.option_count }));
    const answers = rows.map((r) => ({ questionId: r.question_id, selectedOption: byQ.get(r.question_id)?.selected_option ?? null }));

    let result: MockResult;
    const mockSession = { id: s.id, studentId: s.student_id, examId: edition.config.id, subjects: s.subjects, startedAt: s.started_at, supervised: s.supervised, hintsUsed: s.hints_used, pauseCount: s.pause_count, questionIds: rows.map((r) => r.question_id) };
    if (s.kind === "full_mock") result = scoreMock(edition.config, mockSession, key, { answers, receivedAt });
    else if (s.kind === "diagnostic") result = scoreDiagnostic(edition.config, mockSession, key, { answers, receivedAt });
    else result = summariseDrill(mockSession, key, answers);

    const telemetry: QuestionTelemetry[] = rows.map((r) => {
      const a = byQ.get(r.question_id);
      return {
        questionId: r.question_id,
        subject: r.subject,
        position: r.position,
        timeSpentMs: a?.time_spent_ms ?? undefined,
        answered: a?.selected_option != null,
        correct: a?.selected_option === r.correct_index,
        changes: a?.change_count,
        flagged: a?.flagged,
      };
    });
    const adjusted = s.kind === "drill" ? null : difficultyAdjusted(rows.map((r) => ({ questionId: r.question_id, subject: r.subject, topicId: r.topic_id, difficulty: r.difficulty, correct: byQ.get(r.question_id)?.selected_option === r.correct_index })), s.subjects);
    const limitSeconds = s.time_limit_seconds ?? rows.length * 60;
    const tm = timeManagement({ questions: telemetry, limitSeconds });

    await tx.query(
      `INSERT INTO session_results (session_id, student_id, exam_edition_id, kind, total_points, total_max, overall_percent, subjects, topic_loss,
         eligible_for_prediction, ineligible_reasons, supervised, time_management, auto_submitted, taken_at, submitted_at, adjusted_percent, adjusted_subjects)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10,$11,$12,$13::jsonb,$14,$15,$16,$17,$18::jsonb)`,
      [
        s.id, s.student_id, s.exam_edition_id, s.kind, result.totalPoints, result.totalMax, result.overallPercent,
        JSON.stringify(result.subjects), JSON.stringify(result.topicLoss),
        s.kind === "full_mock" && result.eligibleForPrediction, result.ineligibleReasons, s.supervised, JSON.stringify(tm), auto, s.started_at, receivedAt,
        adjusted ? adjusted.overallPercent : null, adjusted ? JSON.stringify(adjusted.subjects) : null,
      ],
    );
    if (s.kind !== "drill") {
      for (const r of rows) {
        const a = byQ.get(r.question_id);
        if (a?.selected_option == null) continue;
        await this.insertAttempt(tx, { s, q: r, original: a.selected_option, correct: a.selected_option === r.correct_index, timeSpentMs: a.time_spent_ms, now: receivedAt });
      }
    }
    await tx.query("UPDATE exam_sessions SET status = $2, submitted_at = $3, paused_at = NULL WHERE id = $1", [s.id, auto ? "auto_submitted" : "submitted", receivedAt]);

    // effort rewards for finishing; capped per day and idempotent per session
    if (s.kind === "drill") {
      const answered = rows.filter((r) => byQ.get(r.question_id)?.selected_option != null).length;
      await this.xp.award(tx, s.student_id, { kind: "drill_completed", questions: answered }, { type: "session", id: s.id }, receivedAt);
      if (s.daily_plan_id !== null && s.plan_item !== null) await this.markPlanItemDone(tx, s, receivedAt);
    } else {
      await this.xp.award(tx, s.student_id, { kind: "mock_completed", serverValidated: true }, { type: "session", id: s.id }, receivedAt);
    }
  }

  /** A daily-plan item is done when its drill is finished; the whole plan completes with its last item. */
  private async markPlanItemDone(tx: Db, s: SessionRow, at: Date) {
    const plan = await one<{ items: { doneAt?: string | null }[] }>(tx, "SELECT items FROM daily_plans WHERE id = $1 FOR UPDATE", [s.daily_plan_id]);
    if (!plan || !plan.items[s.plan_item!]) return;
    plan.items[s.plan_item!]!.doneAt = at.toISOString();
    const complete = plan.items.every((i) => !!i.doneAt);
    await tx.query("UPDATE daily_plans SET items = $2::jsonb, completed_at = CASE WHEN $3 THEN $4::timestamptz ELSE completed_at END WHERE id = $1", [s.daily_plan_id, JSON.stringify(plan.items), complete, at]);
  }

  // ------------------------------------------------------------ results

  async result(student: AuthUser, id: string) {
    const s = await this.loadOwned(this.db, student, id);
    if (s.status === "in_progress") return fail(409, "not_finished", "Submit the test to see your result.");
    if (s.status === "abandoned") return notFound("no_result");
    const r = await one<{
      total_points: string; total_max: string; overall_percent: string; subjects: SubjectResult[]; topic_loss: TopicLoss[];
      eligible_for_prediction: boolean; ineligible_reasons: string[]; time_management: unknown; auto_submitted: boolean; submitted_at: Date;
    }>(this.db, "SELECT * FROM session_results WHERE session_id = $1", [id]);
    if (!r) return notFound("no_result");
    const rows = await this.keyRows(this.db, id);
    const answers = await all<StoredAnswer>(this.db, "SELECT question_id, selected_option, selected_position, client_seq, time_spent_ms, change_count, flagged FROM session_answers WHERE session_id = $1", [id]);
    const byQ = new Map(answers.map((a) => [a.question_id, a]));
    const edition = await this.catalog.getByEditionId(s.exam_edition_id);
    const fullAllowed = await this.ent.can(student.id, "full_explanations", edition.examId);
    const sources = new Map(
      (await all<{ question_id: string; worked_solution: string | null; option_explanations: (string | null)[] | null }>(
        this.db,
        "SELECT sq.question_id, v.worked_solution, v.option_explanations FROM session_questions sq JOIN question_versions v ON v.id = sq.question_version_id WHERE sq.session_id = $1",
        [id],
      )).map((r) => [r.question_id, r]),
    );
    return {
      session: { id, kind: s.kind, exam: edition.config.id, subjects: s.subjects, status: s.status, supervised: s.supervised, short: s.short, startedAt: s.started_at, submittedAt: r.submitted_at, autoSubmitted: r.auto_submitted },
      result: {
        totalPoints: Number(r.total_points),
        totalMax: Number(r.total_max),
        overallPercent: Number(r.overall_percent),
        subjects: r.subjects,
        topicLoss: r.topic_loss,
        countsTowardPrediction: r.eligible_for_prediction,
        notCountedBecause: r.ineligible_reasons,
      },
      timeManagement: r.time_management,
      review: rows.map((q) => {
        const a = byQ.get(q.question_id);
        const selected = a?.selected_option ?? null;
        return {
          position: q.position,
          questionId: q.question_id,
          subject: q.subject,
          topicId: q.topic_id,
          stem: q.stem,
          options: q.option_order.map((i) => q.options[i]!),
          selectedPosition: a?.selected_position ?? null,
          correctPosition: q.option_order.indexOf(q.correct_index),
          correct: selected !== null && selected === q.correct_index,
          flagged: a?.flagged ?? false,
          // every plan: the short reason. Paid plans: the full worked solution and why the chosen option is wrong.
          explanation: explain({ workedSolution: sources.get(q.question_id)?.worked_solution, optionExplanations: sources.get(q.question_id)?.option_explanations, correctIndex: q.correct_index }, selected, fullAllowed),
        };
      }),
    };
  }

  async history(student: AuthUser, limit = 30) {
    const rows = await all<{ id: string; kind: string; status: string; started_at: Date; submitted_at: Date | null; overall_percent: string | null; total_points: string | null; total_max: string | null; eligible: boolean | null; exam: string }>(
      this.db,
      `SELECT s.id, s.kind, s.status, s.started_at, s.submitted_at, r.overall_percent, r.total_points, r.total_max, r.eligible_for_prediction AS eligible, e.code AS exam
       FROM exam_sessions s JOIN exam_editions ed ON ed.id = s.exam_edition_id JOIN exams e ON e.id = ed.exam_id LEFT JOIN session_results r ON r.session_id = s.id
       WHERE s.student_id = $1 ORDER BY s.started_at DESC LIMIT $2`,
      [student.id, Math.min(limit, 100)],
    );
    return rows.map((r) => ({
      id: r.id, kind: r.kind, exam: r.exam, status: r.status, startedAt: r.started_at, submittedAt: r.submitted_at,
      overallPercent: r.overall_percent === null ? null : Number(r.overall_percent),
      totalPoints: r.total_points === null ? null : Number(r.total_points),
      totalMax: r.total_max === null ? null : Number(r.total_max),
      countsTowardPrediction: r.eligible,
    }));
  }

  // ------------------------------------------------------------ housekeeping

  /**
   * Run every minute. Finishes timed tests whose time (plus grace) has passed,
   * and closes tests left paused or idle for a day so they cannot block the student.
   */
  async sweep(now: Date = this.clock.now()) {
    const due = await all<{ id: string; student_id: string }>(
      this.db,
      `SELECT id, student_id FROM exam_sessions WHERE status = 'in_progress' AND kind <> 'drill' AND paused_at IS NULL AND deadline_at + ($1 || ' seconds')::interval < $2`,
      [String(SUBMIT_GRACE_SECONDS), now],
    );
    let finalised = 0;
    for (const d of due) {
      let kind: string | null = null;
      await this.db.tx(async (tx) => {
        const s = await one<SessionRow>(tx, "SELECT * FROM exam_sessions WHERE id = $1 FOR UPDATE", [d.id]);
        if (!s || s.status !== "in_progress" || !this.isExpired(s, now)) return;
        await this.finalise(tx, s, s.deadline_at!, true);
        finalised++;
        kind = s.kind;
      });
      if (kind) await this.trackFinished(kind, d.student_id, true);
    }
    const cutoff = new Date(now.getTime() - DAY_MS);
    const idle = await this.db.query(
      `UPDATE exam_sessions SET status = 'abandoned' WHERE status = 'in_progress' AND ((kind = 'drill' AND last_seen_at < $1) OR (paused_at IS NOT NULL AND paused_at < $1)) RETURNING id`,
      [cutoff],
    );
    return { finalised, abandoned: idle.rows.length };
  }
}

/** Drills have no pass mark: a plain summary by subject and topic. */
function summariseDrill(session: { id: string; studentId: string; examId: string; startedAt: Date; supervised: boolean; subjects: string[] }, key: AnswerKeyItem[], answers: { questionId: string; selectedOption: number | null }[]): MockResult {
  const chosen = new Map(answers.map((a) => [a.questionId, a.selectedOption]));
  const total = key.length;
  const correctOf = (k: AnswerKeyItem) => chosen.get(k.questionId) === k.correctOption;
  const subjects: SubjectResult[] = session.subjects.map((code) => {
    const ks = key.filter((k) => k.subject === code);
    const correct = ks.filter(correctOf).length;
    const percent = ks.length ? Math.round((correct / ks.length) * 10000) / 100 : 0;
    return { code, total: ks.length, answered: ks.filter((k) => chosen.get(k.questionId) != null).length, correct, points: percent, percent };
  });
  const byTopic = new Map<string, TopicLoss>();
  for (const k of key) {
    const t = byTopic.get(k.topicId) ?? { subject: k.subject, topicId: k.topicId, questions: 0, wrong: 0, marksLost: 0 };
    t.questions++;
    if (!correctOf(k)) {
      t.wrong++;
      t.marksLost += 100 / Math.max(1, total);
    }
    byTopic.set(k.topicId, t);
  }
  const correctAll = key.filter(correctOf).length;
  const pct = total ? Math.round((correctAll / total) * 10000) / 100 : 0;
  return {
    sessionId: session.id,
    studentId: session.studentId,
    examId: session.examId,
    serverValidated: true,
    supervised: session.supervised,
    takenAt: session.startedAt,
    subjects,
    totalPoints: pct,
    totalMax: 100,
    overallPercent: pct,
    topicLoss: [...byTopic.values()].map((t) => ({ ...t, marksLost: Math.round(t.marksLost * 100) / 100 })).sort((a, b) => b.marksLost - a.marksLost),
    ineligibleReasons: ["not_full_length"],
    eligibleForPrediction: false,
  };
}
