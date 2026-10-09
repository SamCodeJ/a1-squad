import { ExamConfig, ExamId } from "./exams";
import { Question, validateQuestion } from "./content";

/**
 * Bulk question import (R1.13). Three formats produce the same intermediate
 * shape; `buildPreview` validates it and turns valid rows into DRAFT questions.
 * Imports never create approved content: items always start as drafts and go
 * through the review workflow.
 *
 *  - Readefined format A:  CATEGORY / DIFFICULTY headers, "Question N. stem",
 *    "A) .. B) .. C) .. D) ..", "Correct Answer: <letter>"
 *  - Readefined format B:  blocks of "Question:" / "Content:" / "Answer:" /
 *    "Option:" lines. The Answer line may be anywhere in the block; its position
 *    among the option lines is the position of the correct option.
 *  - CSV / Excel:          one column per content-model field (Excel is converted
 *    to rows by the API layer, then handled by `parseTabular`).
 */

export interface RawImportedQuestion {
  /** 1-based line (text formats) or row number (tabular) where the item starts. */
  rowNo: number;
  categoryText?: string;
  subjectText?: string;
  topicText?: string;
  topicCode?: string;
  prerequisiteTopicCodes?: string[];
  examCodes?: string[];
  difficulty?: number;
  sourceType?: "past_question" | "original";
  sourceYear?: number;
  stem: string;
  options: string[];
  correctIndex: number | null;
  workedSolution?: string;
  optionExplanations?: (string | null)[];
  /** Problems found while parsing (structure), before content validation. */
  parseErrors: string[];
}

export type ImportFormat = "readefined_a" | "readefined_b" | "csv";

/** EASY/MEDIUM/HARD map onto the 1-5 scale. Reviewers refine them later. */
export const DIFFICULTY_LABELS: Record<string, number> = { EASY: 2, MEDIUM: 3, HARD: 4 };

const LETTERS = ["A", "B", "C", "D", "E"];

function parseDifficulty(value: string | undefined): { value?: number; error?: string } {
  if (value === undefined || value.trim() === "") return {};
  const v = value.trim().toUpperCase();
  if (v in DIFFICULTY_LABELS) return { value: DIFFICULTY_LABELS[v]! };
  const n = Number(v);
  if (Number.isInteger(n) && n >= 1 && n <= 5) return { value: n };
  return { error: `Unknown difficulty "${value.trim()}" (use EASY, MEDIUM, HARD or 1-5)` };
}

function normText(s: string): string {
  return s.toLowerCase().replace(/\s+/g, " ").trim();
}

function letterIndex(answer: string, options: string[]): number | null {
  const a = answer.trim();
  if (!a) return null;
  const m = /^\(?([A-Ea-e])\)?(?:[\s.:)-]|$)/.exec(a);
  if (m) {
    const idx = LETTERS.indexOf(m[1]!.toUpperCase());
    return idx < options.length ? idx : null;
  }
  const byText = options.findIndex((o) => normText(o) === normText(a));
  return byText >= 0 ? byText : null;
}

/** Split "A) x   B) y  C) z D) w" (or a single option) into option texts, starting at letter `expected`. */
function readOptions(line: string, expected: number): { texts: string[]; next: number } {
  const texts: string[] = [];
  let rest = line;
  let idx = expected;
  while (idx < LETTERS.length) {
    const start = new RegExp(`^\\(?${LETTERS[idx]}[).]\\s*`);
    const m = start.exec(rest);
    if (!m) break;
    rest = rest.slice(m[0].length);
    const nextL = LETTERS[idx + 1];
    let end = rest.length;
    if (nextL) {
      const nm = new RegExp(`\\s+\\(?${nextL}[).]\\s`).exec(rest + " ");
      if (nm) end = nm.index;
    }
    texts.push(rest.slice(0, end).trim());
    rest = rest.slice(end).trimStart();
    idx++;
    if (!rest) break;
  }
  return { texts, next: idx };
}

// ---------------------------------------------------------------- format A

export function parseFormatA(text: string): RawImportedQuestion[] {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  const out: RawImportedQuestion[] = [];
  let category: string | undefined;
  let difficultyRaw: string | undefined;
  let cur: (RawImportedQuestion & { stage: "stem" | "options" | "done"; answer?: string; diffRaw?: string }) | null = null;

  const flush = () => {
    if (!cur) return;
    const { stage: _s, answer, diffRaw, ...q } = cur;
    const d = parseDifficulty(diffRaw);
    if (d.error) q.parseErrors.push(d.error);
    q.difficulty = d.value;
    if (answer === undefined) q.parseErrors.push("Missing 'Correct Answer:' line");
    else {
      q.correctIndex = letterIndex(answer, q.options);
      if (q.correctIndex === null) q.parseErrors.push(`Correct Answer "${answer}" does not match an option`);
    }
    if (q.options.length === 0) q.parseErrors.push("No options found (expected A) B) C) D))");
    q.stem = q.stem.trim();
    out.push(q);
    cur = null;
  };

  lines.forEach((raw, i) => {
    const t = raw.trim();
    if (!t) return;
    let m: RegExpExecArray | null;
    if ((m = /^CATEGORY\s*:\s*(.*)$/i.exec(t))) {
      flush();
      category = m[1]!.trim();
      return;
    }
    if ((m = /^DIFFICULTY\s*:\s*(.*)$/i.exec(t))) {
      flush();
      difficultyRaw = m[1]!.trim();
      return;
    }
    if ((m = /^Question\s*\d*\s*[.):-]\s*(.*)$/i.exec(t))) {
      flush();
      cur = { rowNo: i + 1, categoryText: category, stem: m[1] ?? "", options: [], correctIndex: null, parseErrors: [], stage: "stem", diffRaw: difficultyRaw };
      return;
    }
    if (!cur) return; // text before the first question (headers/notes) is ignored
    if ((m = /^Correct\s*Answer\s*:\s*(.*)$/i.exec(t))) {
      cur.answer = m[1]!;
      cur.stage = "done";
      return;
    }
    const expected = cur.options.length;
    if (cur.stage !== "done" && new RegExp(`^\\(?${LETTERS[expected] ?? "Z"}[).]\\s`).test(t + " ")) {
      const { texts } = readOptions(t, expected);
      cur.options.push(...texts);
      cur.stage = "options";
      return;
    }
    if (cur.stage === "stem") cur.stem += "\n" + t;
    else if (cur.stage === "options" && cur.options.length) cur.options[cur.options.length - 1] += " " + t;
  });
  flush();
  return out;
}

// ---------------------------------------------------------------- format B

export function parseFormatB(text: string): RawImportedQuestion[] {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  const out: RawImportedQuestion[] = [];
  type Block = RawImportedQuestion & { answers: number; field: "content" | "option" | "meta" | null; diffRaw?: string };
  let cur: Block | null = null;

  const start = (rowNo: number): Block => ({ rowNo, stem: "", options: [], correctIndex: null, parseErrors: [], answers: 0, field: null });
  const flush = () => {
    if (!cur) return;
    const { answers, field: _f, diffRaw, ...q } = cur;
    const d = parseDifficulty(diffRaw);
    if (d.error) q.parseErrors.push(d.error);
    q.difficulty = d.value;
    if (answers === 0) q.parseErrors.push("Missing 'Answer:' line");
    if (answers > 1) q.parseErrors.push("More than one 'Answer:' line");
    if (!q.stem.trim()) q.parseErrors.push("Missing 'Content:' line");
    q.stem = q.stem.trim();
    out.push(q);
    cur = null;
  };

  lines.forEach((raw, i) => {
    const t = raw.trim();
    const m = /^(Question|Content|Answer|Option|Category|Difficulty|Explanation|Solution)\s*:\s*(.*)$/i.exec(t);
    if (!m) {
      if (!t || !cur) return;
      if (cur.field === "content") cur.stem += "\n" + t;
      else if (cur.field === "option") cur.options[cur.options.length - 1] += " " + t;
      else if (cur.field === "meta") cur.workedSolution = (cur.workedSolution ?? "") + "\n" + t;
      return;
    }
    const label = m[1]!.toLowerCase();
    const value = m[2]!.trim();
    if (label === "question") {
      flush();
      cur = start(i + 1);
      if (value) {
        cur.stem = value;
        cur.field = "content";
      }
      return;
    }
    if (!cur) cur = start(i + 1);
    switch (label) {
      case "content":
        cur.stem = value;
        cur.field = "content";
        break;
      case "answer":
        cur.answers++;
        if (cur.answers === 1) cur.correctIndex = cur.options.length;
        cur.options.push(value);
        cur.field = "option";
        break;
      case "option":
        cur.options.push(value);
        cur.field = "option";
        break;
      case "category":
        cur.categoryText = value;
        cur.field = null;
        break;
      case "difficulty":
        cur.diffRaw = value;
        cur.field = null;
        break;
      case "explanation":
      case "solution":
        cur.workedSolution = value;
        cur.field = "meta";
        break;
    }
  });
  flush();
  return out;
}

// -------------------------------------------------------------------- CSV

/** RFC 4180 CSV: quoted fields, escaped quotes, newlines inside quotes, BOM. */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (inQuotes) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else inQuotes = false;
      } else field += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      if (row.some((x) => x.trim() !== "")) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((x) => x.trim() !== "")) rows.push(row);
  return rows;
}

export const CSV_COLUMNS = [
  "exam_codes",
  "subject",
  "topic_code",
  "topic",
  "prerequisite_topic_codes",
  "difficulty",
  "source_type",
  "source_year",
  "stem",
  "option_a",
  "option_b",
  "option_c",
  "option_d",
  "option_e",
  "correct",
  "worked_solution",
  "explanation_a",
  "explanation_b",
  "explanation_c",
  "explanation_d",
  "explanation_e",
] as const;

const REQUIRED_COLUMNS = ["subject", "stem", "option_a", "option_b", "correct"];

function splitList(v: string | undefined): string[] {
  return (v ?? "")
    .split(/[;|]/)
    .map((x) => x.trim())
    .filter(Boolean);
}

/** `rows[0]` is the header. Works for CSV and for Excel sheets converted to string rows. */
export function parseTabular(rows: string[][]): { items: RawImportedQuestion[]; headerErrors: string[] } {
  if (rows.length === 0) return { items: [], headerErrors: ["The file is empty"] };
  const header = rows[0]!.map((h) => h.trim().toLowerCase().replace(/[\s-]+/g, "_"));
  const headerErrors = REQUIRED_COLUMNS.filter((c) => !header.includes(c)).map((c) => `Missing required column "${c}"`);
  const unknown = header.filter((h) => h && !(CSV_COLUMNS as readonly string[]).includes(h));
  if (unknown.length) headerErrors.push(`Unknown columns ignored: ${unknown.join(", ")}`);
  if (REQUIRED_COLUMNS.some((c) => !header.includes(c))) return { items: [], headerErrors };

  const items = rows.slice(1).map((cells, i): RawImportedQuestion => {
    const get = (name: string) => {
      const idx = header.indexOf(name);
      return idx >= 0 ? (cells[idx] ?? "").trim() : "";
    };
    const errors: string[] = [];
    const options: string[] = [];
    const explanations: (string | null)[] = [];
    let gap = false;
    ["a", "b", "c", "d", "e"].forEach((l) => {
      const o = get(`option_${l}`);
      if (o) {
        if (gap) errors.push(`option_${l} is filled but an earlier option is empty`);
        options.push(o);
        explanations.push(get(`explanation_${l}`) || null);
      } else gap = true;
    });
    const correctRaw = get("correct");
    let correctIndex: number | null = null;
    if (correctRaw) {
      correctIndex = letterIndex(correctRaw, options);
      if (correctIndex === null) errors.push(`correct "${correctRaw}" does not match an option`);
    } else errors.push("correct is empty");

    const d = parseDifficulty(get("difficulty"));
    if (d.error) errors.push(d.error);
    const st = get("source_type").toLowerCase();
    if (st && st !== "past_question" && st !== "original") errors.push(`source_type must be past_question or original`);
    const yearRaw = get("source_year");
    const year = yearRaw ? Number(yearRaw) : undefined;
    if (yearRaw && !Number.isInteger(year)) errors.push("source_year must be a number");

    return {
      rowNo: i + 2,
      subjectText: get("subject") || undefined,
      topicText: get("topic") || undefined,
      topicCode: get("topic_code") || undefined,
      prerequisiteTopicCodes: splitList(get("prerequisite_topic_codes")),
      examCodes: splitList(get("exam_codes")).map((c) => c.toUpperCase()),
      difficulty: d.value,
      sourceType: (st as "past_question" | "original") || undefined,
      sourceYear: year && Number.isInteger(year) ? year : undefined,
      stem: get("stem"),
      options,
      correctIndex,
      workedSolution: get("worked_solution") || undefined,
      optionExplanations: explanations,
      parseErrors: errors,
    };
  });
  return { items, headerErrors };
}

export function detectTextFormat(text: string): "readefined_a" | "readefined_b" | null {
  if (/^\s*Question\s*:\s*$/im.test(text) || /^\s*Content\s*:/im.test(text)) return "readefined_b";
  if (/^\s*Question\s*\d*\s*[.):-]/im.test(text)) return "readefined_a";
  return null;
}

// ---------------------------------------------------------------- preview

export interface ImportContext {
  exams: ExamConfig[];
  /** Exams to attach when a row does not say (e.g. the exam picked in the upload form). */
  defaultExamIds: ExamId[];
  authorId: string;
  now: Date;
  newId: () => string;
  /** Resolve free text ("Use of English", "maths") to a subject code. */
  resolveSubject?: (text: string) => string | null;
  /** Resolve a topic by code or by name within a subject. */
  resolveTopic: (subject: string, ref: { code?: string; text?: string }) => string | null;
}

export interface PreviewRow {
  rowNo: number;
  question?: Question;
  errors: string[];
  warnings: string[];
  /** Only rows with no errors can be committed. */
  valid: boolean;
}

const SUBJECT_ALIASES: Record<string, string> = {
  english: "english",
  "use of english": "english",
  "english language": "english",
  maths: "mathematics",
  math: "mathematics",
  mathematics: "mathematics",
  "general mathematics": "mathematics",
  physics: "physics",
  chemistry: "chemistry",
  biology: "biology",
  economics: "economics",
  government: "government",
  literature: "literature",
  "literature in english": "literature",
  civic: "civic",
  "civic education": "civic",
  commerce: "commerce",
  accounting: "accounting",
  "principles of accounts": "accounting",
  geography: "geography",
};

export function defaultResolveSubject(exams: ExamConfig[]): (text: string) => string | null {
  const known = new Set(exams.flatMap((e) => e.subjects.map((s) => s.code)));
  return (text) => {
    const t = normText(text);
    const alias = SUBJECT_ALIASES[t];
    if (alias && known.has(alias)) return alias;
    if (known.has(t)) return t;
    for (const e of exams) {
      const hit = e.subjects.find((s) => normText(s.name) === t);
      if (hit) return hit.code;
    }
    return null;
  };
}

/** "Mathematics / Quadratic Equations", "Maths > Algebra", "English: Concord" -> [subject, topic?] */
export function splitCategory(category: string): { subject: string; topic?: string } {
  const parts = category.split(/\s*(?:\/|>|:|\|| - )\s*/).filter(Boolean);
  return { subject: parts[0] ?? category.trim(), topic: parts.length > 1 ? parts.slice(1).join(" / ") : undefined };
}

export function buildPreview(items: RawImportedQuestion[], ctx: ImportContext): PreviewRow[] {
  const resolveSubject = ctx.resolveSubject ?? defaultResolveSubject(ctx.exams);
  const seenStems = new Map<string, number>();

  return items.map((raw): PreviewRow => {
    const errors = [...raw.parseErrors];
    const warnings: string[] = [];

    let subjectText = raw.subjectText;
    let topicText = raw.topicText;
    if (!subjectText && raw.categoryText) {
      const c = splitCategory(raw.categoryText);
      subjectText = c.subject;
      topicText = topicText ?? c.topic;
    }
    const subject = subjectText ? resolveSubject(subjectText) : null;
    if (!subject) errors.push(subjectText ? `Unknown subject "${subjectText}"` : "Subject is missing");

    let topicId: string | null = null;
    if (subject) {
      topicId = raw.topicCode || topicText ? ctx.resolveTopic(subject, { code: raw.topicCode, text: topicText }) : null;
      if (!topicId) errors.push(raw.topicCode || topicText ? `Topic "${raw.topicCode ?? topicText}" is not in the syllabus map for ${subject}` : "Topic is missing");
    }

    const key = normText(raw.stem);
    if (key) {
      const first = seenStems.get(key);
      if (first !== undefined) warnings.push(`Possible duplicate of row ${first}`);
      else seenStems.set(key, raw.rowNo);
    }
    if (raw.difficulty === undefined) warnings.push("No difficulty given; defaulting to 3 for the reviewer to adjust");

    const examIds = (raw.examCodes && raw.examCodes.length ? raw.examCodes : ctx.defaultExamIds) as ExamId[];
    const question: Question = {
      id: ctx.newId(),
      examIds,
      subject: subject ?? "",
      topicId: topicId ?? "",
      prerequisiteSkillIds: [],
      difficulty: (raw.difficulty ?? 3) as Question["difficulty"],
      difficultySource: "reviewer_estimate",
      source: raw.sourceType === "past_question" ? { type: "past_question", year: raw.sourceYear ?? NaN } : { type: "original" },
      stem: raw.stem,
      options: raw.options,
      correctOption: raw.correctIndex ?? -1,
      workedSolution: raw.workedSolution ?? "",
      optionExplanations: raw.optionExplanations?.length === raw.options.length ? raw.optionExplanations : raw.options.map(() => null),
      imageUrls: [],
      // Imports ALWAYS start as drafts, whatever the file says.
      status: "draft",
      authorId: ctx.authorId,
      reviewerId: null,
      version: 1,
      history: [{ version: 1, at: ctx.now, byUserId: ctx.authorId, fromStatus: null, toStatus: "draft", note: `imported (row ${raw.rowNo})` }],
    };

    if (raw.options.length > 0 && raw.correctIndex !== null) {
      errors.push(...validateQuestion(question, ctx.exams, { now: ctx.now }).filter((e) => !errors.includes(e)));
    }
    return { rowNo: raw.rowNo, question: errors.length ? undefined : question, errors, warnings, valid: errors.length === 0 };
  });
}

export function importSummary(rows: PreviewRow[]) {
  const valid = rows.filter((r) => r.valid).length;
  return { total: rows.length, valid, invalid: rows.length - valid, withWarnings: rows.filter((r) => r.warnings.length).length };
}
