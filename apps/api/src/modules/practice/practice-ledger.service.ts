import { Inject, Injectable } from "@nestjs/common";
import { lagosDay, revengeSchedule } from "@a1/core";
import { Db, one } from "../../db/db";
import { XpService } from "./xp.service";

export interface AttemptFacts {
  attemptId: number;
  studentId: string;
  sessionId: string;
  sessionKind: "diagnostic" | "full_mock" | "drill";
  purpose: "practice" | "plan" | "revenge" | "mistakes" | "assignment";
  questionId: string;
  versionId: string;
  subject: string;
  topicId: string;
  selectedOption: number;
  correct: boolean;
  at: Date;
}

/**
 * Everything that follows from one recorded attempt: the mistake bank, revenge
 * rounds and XP. Runs inside the same transaction as the attempt itself, so the
 * ledger and its consequences can never disagree.
 */
@Injectable()
export class PracticeLedger {
  constructor(@Inject(XpService) private xp: XpService) {}

  async afterAttempt(tx: Db, a: AttemptFacts): Promise<{ xp: number }> {
    const today = lagosDay(a.at);
    const earlier = await one(tx, "SELECT 1 FROM attempts WHERE student_id = $1 AND question_id = $2 AND id < $3 LIMIT 1", [a.studentId, a.questionId, a.attemptId]);
    const isFirst = !earlier;
    let xp = 0;

    if (!a.correct) {
      await tx.query(
        `INSERT INTO mistake_bank (student_id, question_id, subject, topic_id, last_question_version_id, last_selected_option, saved_at, last_wrong_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$7)
         ON CONFLICT (student_id, question_id) DO UPDATE SET wrong_count = mistake_bank.wrong_count + 1, last_wrong_at = EXCLUDED.last_wrong_at,
           last_question_version_id = EXCLUDED.last_question_version_id, last_selected_option = EXCLUDED.last_selected_option, mastered_at = NULL`,
        [a.studentId, a.questionId, a.subject, a.topicId, a.versionId, a.selectedOption, a.at],
      );
      if (isFirst) {
        // only the FIRST miss schedules revenge rounds, so getting it wrong again cannot restart the clock
        for (const slot of revengeSchedule(today)) {
          await tx.query("INSERT INTO revenge_items (student_id, question_id, source_attempt_id, stage, due_on) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING", [a.studentId, a.questionId, a.attemptId, slot.stage, slot.dueOn]);
        }
      }
    }

    if (a.purpose === "revenge" || a.purpose === "mistakes") {
      // coming back to a question: settle whatever was due and mark it mastered if it is now right
      const settled = await tx.query(
        "UPDATE revenge_items SET done_at = $3, was_correct = $4, answered_session_id = $5 WHERE student_id = $1 AND question_id = $2 AND done_at IS NULL AND due_on <= $6 RETURNING id",
        [a.studentId, a.questionId, a.at, a.correct, a.sessionId, today],
      );
      if (a.correct) await tx.query("UPDATE mistake_bank SET mastered_at = $3 WHERE student_id = $1 AND question_id = $2 AND mastered_at IS NULL", [a.studentId, a.questionId, a.at]);
      if (a.purpose === "revenge" && settled.rows.length > 0) xp += await this.xp.award(tx, a.studentId, { kind: "revenge_review", correct: a.correct }, { type: "revenge", id: `${a.sessionId}:${a.questionId}` }, a.at);
    } else if (a.sessionKind === "drill") {
      xp += await this.xp.award(tx, a.studentId, { kind: "drill_question", firstAttempt: isFirst, correct: a.correct }, { type: "attempt", id: String(a.attemptId) }, a.at);
    }
    return { xp };
  }
}
