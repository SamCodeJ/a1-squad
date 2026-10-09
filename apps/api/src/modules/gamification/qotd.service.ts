import { Inject, Injectable } from "@nestjs/common";
import { ExamId, addLagosDays, explain, lagosDay, qotdPercentCorrect } from "@a1/core";
import { DB, Db, all, one } from "../../db/db";
import { AuthUser } from "../../common/auth";
import { CLOCK, Clock } from "../../common/platform";
import { badRequest, conflict, forbidden, isUniqueViolation, notFound } from "../../common/errors";
import { EntitlementService } from "../billing/entitlement.service";
import { ExamCatalog } from "../exams/exam-catalog.service";
import { XpService } from "../practice/xp.service";

interface QotdRow {
  day: Date | string;
  exam_id: string;
  question_version_id: string;
  stem: string;
  options: string[];
  correct_index: number;
  worked_solution: string | null;
  option_explanations: (string | null)[] | null;
  subject: string;
}

/** Question of the Day (R1.7): one question per exam each Lagos day, the same for everyone, with the share who got it right. */
@Injectable()
export class QotdService {
  constructor(
    @Inject(DB) private db: Db,
    @Inject(CLOCK) private clock: Clock,
    @Inject(ExamCatalog) private catalog: ExamCatalog,
    @Inject(EntitlementService) private ent: EntitlementService,
    @Inject(XpService) private xp: XpService,
  ) {}

  /** Today's question for the exam, choosing and storing it on first request. It avoids questions used in the last 120 days. */
  private async todays(examId: string, day: string): Promise<QotdRow> {
    const read = () =>
      one<QotdRow>(
        this.db,
        `SELECT d.day, d.exam_id, d.question_version_id, v.stem, v.options, v.correct_index, v.worked_solution, v.option_explanations, v.subject
         FROM qotd d JOIN question_versions v ON v.id = d.question_version_id WHERE d.day = $1::date AND d.exam_id = $2`,
        [day, examId],
      );
    const have = await read();
    if (have) return have;
    const pick = (avoidRecent: boolean) =>
      one<{ question_id: string; vid: string }>(
        this.db,
        `SELECT q.question_id, q.vid FROM (
           SELECT DISTINCT ON (v.question_id) v.question_id, v.id AS vid
           FROM question_versions v JOIN question_exams qe ON qe.question_version_id = v.id
           WHERE v.status = 'approved' AND qe.exam_id = $1 ${avoidRecent ? "AND v.question_id NOT IN (SELECT question_id FROM qotd WHERE exam_id = $1 AND day > $2::date - 120)" : ""}
           ORDER BY v.question_id, v.version DESC) q
         ORDER BY md5($2::date::text || q.question_id::text) LIMIT 1`,
        [examId, day],
      );
    const chosen = (await pick(true)) ?? (await pick(false));
    if (!chosen) return notFound("no_question_today");
    await this.db.query("INSERT INTO qotd (day, exam_id, question_id, question_version_id) VALUES ($1::date,$2,$3,$4) ON CONFLICT DO NOTHING", [day, examId, chosen.question_id, chosen.vid]);
    return (await read())!;
  }

  private async tally(day: string, examId: string) {
    const r = await one<{ n: string; c: string }>(this.db, "SELECT count(*)::text AS n, count(*) FILTER (WHERE correct)::text AS c FROM qotd_answers WHERE day = $1::date AND exam_id = $2", [day, examId]);
    return { answers: Number(r!.n), correct: Number(r!.c) };
  }

  private async reveal(student: AuthUser, q: QotdRow, day: string, selected: number) {
    const full = await this.ent.can(student.id, "full_explanations", q.exam_id);
    const t = await this.tally(day, q.exam_id);
    return {
      correct: selected === q.correct_index,
      correctPosition: q.correct_index,
      selectedPosition: selected,
      explanation: explain({ workedSolution: q.worked_solution, optionExplanations: q.option_explanations, correctIndex: q.correct_index }, selected, full),
      percentCorrect: qotdPercentCorrect(t.answers, t.correct),
      answers: t.answers,
    };
  }

  async get(student: AuthUser, examCode: ExamId) {
    if (student.status !== "active") return forbidden("Ask a parent or guardian to confirm your account first.");
    const edition = await this.catalog.getActive(examCode);
    const day = lagosDay(this.clock.now());
    const q = await this.todays(edition.examId, day);
    const mine = await one<{ selected_option: number }>(this.db, "SELECT selected_option FROM qotd_answers WHERE day = $1::date AND exam_id = $2 AND student_id = $3", [day, edition.examId, student.id]);
    return {
      exam: examCode,
      day,
      question: { subject: q.subject, stem: q.stem, options: q.options },
      answered: !!mine,
      nextQuestionOn: addLagosDays(day, 1),
      ...(mine ? { result: await this.reveal(student, q, day, mine.selected_option) } : {}),
    };
  }

  async answer(student: AuthUser, examCode: ExamId, selectedPosition: number) {
    if (student.status !== "active") return forbidden("Ask a parent or guardian to confirm your account first.");
    const now = this.clock.now();
    const edition = await this.catalog.getActive(examCode);
    const day = lagosDay(now);
    const q = await this.todays(edition.examId, day);
    if (selectedPosition < 0 || selectedPosition >= q.options.length) return badRequest("option_invalid", "Choose one of the options.");
    let xp = 0;
    try {
      xp = await this.db.tx(async (tx) => {
        await tx.query("INSERT INTO qotd_answers (day, exam_id, student_id, selected_option, correct, answered_at) VALUES ($1::date,$2,$3,$4,$5,$6)", [day, edition.examId, student.id, selectedPosition, selectedPosition === q.correct_index, now]);
        return this.xp.award(tx, student.id, { kind: "question_of_the_day" }, { type: "qotd", id: `${day}:${edition.examId}` }, now);
      });
    } catch (e) {
      if (isUniqueViolation(e)) return conflict("already_answered", "You have already answered today's question. A new one arrives tomorrow.");
      throw e;
    }
    return { ...(await this.reveal(student, q, day, selectedPosition)), xp };
  }

  /** For tests and the CMS: how many answered the question on a day. */
  async stats(examCode: ExamId, day: string) {
    const edition = await this.catalog.getActive(examCode);
    const t = await this.tally(day, edition.examId);
    return { exam: examCode, day, ...t, percentCorrect: qotdPercentCorrect(t.answers, t.correct), recent: await all<{ day: string }>(this.db, "SELECT day::text FROM qotd WHERE exam_id = $1 ORDER BY day DESC LIMIT 7", [edition.examId]) };
  }
}
