import { randomBytes } from "node:crypto";
import { Db, all } from "../../db/db";
import { fail } from "../../common/errors";

export const MIN_SET_QUESTIONS = 5;

/**
 * A random but fixed set of approved questions for an exam and subject (optionally one topic), so a whole class or group
 * answers exactly the same ones. Refuses when the bank is too thin to make a fair set.
 */
export async function pickQuestionSet(db: Db, f: { examId: string; subject: string; topicId?: string; count: number }): Promise<string[]> {
  const pool = await all<{ question_id: string }>(
    db,
    `SELECT DISTINCT ON (v.question_id) v.question_id
     FROM question_versions v JOIN question_exams qe ON qe.question_version_id = v.id
     WHERE v.status = 'approved' AND qe.exam_id = $1 AND v.subject = $2 ${f.topicId ? "AND v.topic_id = $3" : ""}
     ORDER BY v.question_id, v.version DESC`,
    f.topicId ? [f.examId, f.subject, f.topicId] : [f.examId, f.subject],
  );
  if (pool.length < MIN_SET_QUESTIONS) {
    return fail(409, "not_enough_questions", "There are not enough approved questions for that yet. Try a wider topic or another subject.", { available: pool.length });
  }
  return pool
    .map((r) => ({ id: r.question_id, k: randomBytes(4).readUInt32BE() }))
    .sort((a, b) => a.k - b.k)
    .slice(0, f.count)
    .map((r) => r.id);
}
