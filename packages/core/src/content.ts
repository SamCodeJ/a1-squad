import { ExamConfig, ExamId, getSubject } from "./exams";
import { Role, authorize } from "./rbac";

/**
 * Question content model and review workflow. Maths/physics/chemistry are
 * written in LaTeX (rendered with KaTeX on every client). Only `approved`
 * questions are ever served to students.
 */

export type QuestionStatus = "draft" | "in_review" | "approved" | "retired";

export type QuestionSource = { type: "past_question"; year: number; exam?: ExamId } | { type: "original" };

export interface VersionEntry {
  version: number;
  at: Date;
  byUserId: string;
  fromStatus: QuestionStatus | null;
  toStatus: QuestionStatus;
  note?: string;
}

export interface Question {
  id: string;
  examIds: ExamId[];
  subject: string;
  topicId: string;
  prerequisiteSkillIds: string[];
  /** 1-5. Reviewer-estimated until real attempt data replaces it. */
  difficulty: 1 | 2 | 3 | 4 | 5;
  difficultySource: "reviewer_estimate" | "data";
  source: QuestionSource;
  /** Markdown + LaTeX ($...$ inline, $$...$$ display). */
  stem: string;
  options: string[];
  /** Original option index. */
  correctOption: number;
  workedSolution: string;
  /** One entry per option; the correct option's entry is null. */
  optionExplanations: (string | null)[];
  imageUrls: string[];
  status: QuestionStatus;
  authorId: string;
  reviewerId: string | null;
  version: number;
  history: VersionEntry[];
}

/** Checks `$` pairs and `{}` balance inside LaTeX so KaTeX never throws at a student mid-mock. */
export function latexProblems(text: string): string[] {
  const problems: string[] = [];
  const noEscaped = text.replace(/\\\$/g, "");
  const dollars = (noEscaped.match(/\$/g) ?? []).length;
  if (dollars % 2 !== 0) problems.push("Unbalanced $ in LaTeX");
  const math = [...noEscaped.matchAll(/\$\$?([^$]+)\$\$?/g)].map((m) => m[1] ?? "");
  for (const m of math) {
    let depth = 0;
    for (const ch of m.replace(/\\[{}]/g, "")) {
      if (ch === "{") depth++;
      if (ch === "}") depth--;
      if (depth < 0) break;
    }
    if (depth !== 0) problems.push(`Unbalanced braces in LaTeX: ${m.slice(0, 40)}`);
  }
  return problems;
}

/** Content errors. Call with `forApproval: true` to also require the full solution set. */
export function validateQuestion(q: Question, exams: ExamConfig[], opts: { forApproval?: boolean; now?: Date } = {}): string[] {
  const e: string[] = [];
  if (!q.stem.trim()) e.push("Stem is required");
  if (q.examIds.length === 0) e.push("At least one exam is required");
  if (![1, 2, 3, 4, 5].includes(q.difficulty)) e.push("Difficulty must be 1-5");
  if (!q.topicId) e.push("Syllabus topic is required");
  if (q.source.type === "past_question") {
    const maxYear = (opts.now ?? new Date()).getUTCFullYear() + 1;
    if (!Number.isInteger(q.source.year) || q.source.year < 1978 || q.source.year > maxYear) e.push("Past question needs a valid year");
  }
  if (!Number.isInteger(q.correctOption) || q.correctOption < 0 || q.correctOption >= q.options.length) e.push("Correct option is out of range");
  if (q.options.some((o) => !o.trim())) e.push("Options cannot be empty");
  if (new Set(q.options.map((o) => o.trim())).size !== q.options.length) e.push("Options must be distinct");

  for (const examId of q.examIds) {
    const exam = exams.find((x) => x.id === examId);
    if (!exam) {
      e.push(`Unknown exam ${examId}`);
      continue;
    }
    try {
      const sub = getSubject(exam, q.subject);
      if (q.options.length !== sub.optionsPerQuestion) e.push(`${examId} ${q.subject} needs ${sub.optionsPerQuestion} options`);
    } catch {
      e.push(`${q.subject} is not a ${examId} subject`);
    }
  }

  e.push(...latexProblems([q.stem, ...q.options, q.workedSolution, ...q.optionExplanations.filter((x): x is string => !!x)].join("\n")));

  if (opts.forApproval) {
    if (!q.workedSolution.trim()) e.push("A worked solution is required");
    if (q.optionExplanations.length !== q.options.length) e.push("Provide an explanation entry for every option");
    q.options.forEach((_, i) => {
      if (i === q.correctOption) return;
      if (!q.optionExplanations[i]?.trim()) e.push(`Explain why option ${i + 1} is wrong`);
    });
  }
  return e;
}

const ALLOWED: Record<QuestionStatus, QuestionStatus[]> = {
  draft: ["in_review"],
  in_review: ["approved", "draft"],
  approved: ["retired"],
  retired: [],
};

export class WorkflowError extends Error {}

export function transitionQuestion(
  q: Question,
  to: QuestionStatus,
  actor: { id: string; role: Role },
  exams: ExamConfig[],
  now: Date,
  note?: string,
): Question {
  if (!ALLOWED[q.status].includes(to)) throw new WorkflowError(`Cannot move a ${q.status} question to ${to}`);

  if (to === "in_review" && !authorize(actor.role, "content:question:write")) throw new WorkflowError("Not allowed to submit for review");
  if (to === "approved") {
    if (!authorize(actor.role, "content:question:approve")) throw new WorkflowError("Only reviewers can approve");
    if (actor.id === q.authorId) throw new WorkflowError("Authors cannot approve their own questions");
    const errors = validateQuestion(q, exams, { forApproval: true, now });
    if (errors.length) throw new WorkflowError(`Cannot approve: ${errors.join("; ")}`);
  }
  if (to === "draft" && !authorize(actor.role, "content:question:review")) throw new WorkflowError("Only reviewers can send back to draft");
  if (to === "retired" && !authorize(actor.role, "content:question:retire")) throw new WorkflowError("Not allowed to retire");

  const version = q.version + 1;
  return {
    ...q,
    status: to,
    version,
    reviewerId: to === "approved" || to === "draft" ? actor.id : q.reviewerId,
    history: [...q.history, { version, at: now, byUserId: actor.id, fromStatus: q.status, toStatus: to, note }],
  };
}

/** Editing an approved question never changes what students saw silently: it goes back to draft as a new version. */
export function editQuestion(q: Question, changes: Partial<Pick<Question, "stem" | "options" | "correctOption" | "workedSolution" | "optionExplanations" | "topicId" | "difficulty" | "imageUrls">>, editorId: string, now: Date, note?: string): Question {
  if (q.status === "retired") throw new WorkflowError("Retired questions cannot be edited");
  const version = q.version + 1;
  return {
    ...q,
    ...changes,
    status: "draft",
    reviewerId: null,
    version,
    history: [...q.history, { version, at: now, byUserId: editorId, fromStatus: q.status, toStatus: "draft", note: note ?? "edited" }],
  };
}

/** Students only ever see approved content. */
export function isServable(q: Question): boolean {
  return q.status === "approved";
}
