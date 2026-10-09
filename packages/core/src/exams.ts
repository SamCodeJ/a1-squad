/**
 * Exam structure is CONFIGURATION, not code. These are the seed values loaded
 * into the `exam_configs` table; admins edit them through the CMS afterwards.
 *
 * Anything in `confirm` is unverified and MUST be checked against the latest
 * official brochure / syllabus before launch. `assertLaunchReady` blocks
 * activating an exam in production while it still has open CONFIRM items.
 */

export type ExamId = "UTME" | "WASSCE" | "NECO" | "POST_UTME";

export interface SubjectConfig {
  code: string;
  name: string;
  questionCount: number;
  /** 4 normally; some subjects may need 5 [CONFIRM]. */
  optionsPerQuestion: 4 | 5;
}

export interface GradeBand {
  grade: string;
  /** Inclusive lower bound, as a percentage of the subject's marks. */
  minPercent: number;
  /** A "credit" is C6 or better. */
  credit: boolean;
}

export interface CreditBenchmark {
  creditsRequired: number;
  mustInclude: string[];
}

export type ScoringConfig =
  | { kind: "utme_scaled"; perSubjectMax: number; totalMax: number }
  | { kind: "graded"; bands: GradeBand[]; benchmark: CreditBenchmark };

export interface ExamConfig {
  id: ExamId;
  year: number;
  name: string;
  /** Which exams are live depends on the release. */
  active: boolean;
  subjects: SubjectConfig[];
  /** Subjects that must be in every full sitting (UTME: English). */
  requiredSubjects: string[];
  subjectsPerSitting: { min: number; max: number };
  timeLimitMinutes: number;
  /** Is the time limit for the whole sitting, or per subject paper? */
  timeLimitScope: "sitting" | "subject";
  scoring: ScoringConfig;
  /** Open verification items. Empty = verified. */
  confirm: string[];
}

const WAEC_BANDS: GradeBand[] = [
  { grade: "A1", minPercent: 75, credit: true },
  { grade: "B2", minPercent: 70, credit: true },
  { grade: "B3", minPercent: 65, credit: true },
  { grade: "C4", minPercent: 60, credit: true },
  { grade: "C5", minPercent: 55, credit: true },
  { grade: "C6", minPercent: 50, credit: true },
  { grade: "D7", minPercent: 45, credit: false },
  { grade: "E8", minPercent: 40, credit: false },
  { grade: "F9", minPercent: 0, credit: false },
];

const s = (code: string, name: string, questionCount: number, optionsPerQuestion: 4 | 5 = 4): SubjectConfig => ({
  code,
  name,
  questionCount,
  optionsPerQuestion,
});

const UTME_SUBJECTS = [
  s("english", "Use of English", 60),
  s("mathematics", "Mathematics", 40),
  s("physics", "Physics", 40),
  s("chemistry", "Chemistry", 40),
  s("biology", "Biology", 40),
  s("economics", "Economics", 40),
  s("government", "Government", 40),
  s("literature", "Literature in English", 40),
  s("commerce", "Commerce", 40),
  s("accounting", "Principles of Accounts", 40),
  s("geography", "Geography", 40),
  s("crk", "Christian Religious Studies", 40),
  s("irk", "Islamic Studies", 40),
];

const SCHOOL_CERT_SUBJECTS = [
  s("english", "English Language", 50),
  s("mathematics", "Mathematics", 50),
  s("physics", "Physics", 50),
  s("chemistry", "Chemistry", 50),
  s("biology", "Biology", 50),
  s("economics", "Economics", 50),
  s("government", "Government", 50),
  s("literature", "Literature in English", 50),
  s("civic", "Civic Education", 50),
  s("commerce", "Commerce", 50),
  s("accounting", "Financial Accounting", 50),
  s("geography", "Geography", 50),
];

const WASSCE_BENCHMARK: CreditBenchmark = { creditsRequired: 5, mustInclude: ["english", "mathematics"] };

export const SEED_EXAMS: ExamConfig[] = [
  {
    id: "UTME",
    year: 2027,
    name: "UTME (JAMB)",
    active: true,
    subjects: UTME_SUBJECTS,
    requiredSubjects: ["english"],
    subjectsPerSitting: { min: 4, max: 4 },
    timeLimitMinutes: 120,
    timeLimitScope: "sitting",
    scoring: { kind: "utme_scaled", perSubjectMax: 100, totalMax: 400 },
    confirm: [
      "Questions per subject (English 60 / others 40) - confirm against the latest JAMB brochure",
      "Time limit (120 minutes) - confirm against the latest JAMB brochure",
      "Whether any subject needs 5 options",
    ],
  },
  {
    id: "WASSCE",
    year: 2027,
    name: "WASSCE (WAEC)",
    active: true,
    subjects: SCHOOL_CERT_SUBJECTS,
    requiredSubjects: [],
    subjectsPerSitting: { min: 1, max: 9 },
    timeLimitMinutes: 60,
    timeLimitScope: "subject",
    scoring: { kind: "graded", bands: WAEC_BANDS, benchmark: WASSCE_BENCHMARK },
    confirm: ["Current CBT paper structure (questions and time) per subject for 2027", "Grade band boundaries for CBT scoring"],
  },
  {
    id: "NECO",
    year: 2027,
    name: "NECO SSCE",
    active: false,
    subjects: SCHOOL_CERT_SUBJECTS,
    requiredSubjects: [],
    subjectsPerSitting: { min: 1, max: 9 },
    timeLimitMinutes: 60,
    timeLimitScope: "subject",
    scoring: { kind: "graded", bands: WAEC_BANDS, benchmark: WASSCE_BENCHMARK },
    confirm: ["Current CBT paper structure per subject for 2027", "NECO grade band boundaries"],
  },
  {
    id: "POST_UTME",
    year: 2027,
    name: "Post-UTME",
    active: false,
    subjects: UTME_SUBJECTS,
    requiredSubjects: ["english"],
    subjectsPerSitting: { min: 4, max: 4 },
    timeLimitMinutes: 60,
    timeLimitScope: "sitting",
    scoring: { kind: "utme_scaled", perSubjectMax: 100, totalMax: 400 },
    confirm: ["Post-UTME format is set per university - model per-institution configs before activating"],
  },
];

export function getExam(configs: ExamConfig[], id: ExamId): ExamConfig {
  const e = configs.find((c) => c.id === id);
  if (!e) throw new Error(`Unknown exam: ${id}`);
  return e;
}

export function getSubject(exam: ExamConfig, code: string): SubjectConfig {
  const sub = exam.subjects.find((x) => x.code === code);
  if (!sub) throw new Error(`Subject ${code} is not part of ${exam.id}`);
  return sub;
}

/** Structural validation of an exam config (run by the CMS before saving). */
export function validateExamConfig(exam: ExamConfig): string[] {
  const errors: string[] = [];
  const codes = new Set<string>();
  for (const sub of exam.subjects) {
    if (codes.has(sub.code)) errors.push(`Duplicate subject ${sub.code}`);
    codes.add(sub.code);
    if (!Number.isInteger(sub.questionCount) || sub.questionCount <= 0) errors.push(`${sub.code}: questionCount must be a positive integer`);
    if (sub.optionsPerQuestion !== 4 && sub.optionsPerQuestion !== 5) errors.push(`${sub.code}: optionsPerQuestion must be 4 or 5`);
  }
  for (const r of exam.requiredSubjects) if (!codes.has(r)) errors.push(`Required subject ${r} is not offered`);
  const { min, max } = exam.subjectsPerSitting;
  if (min < 1 || max < min) errors.push("subjectsPerSitting is invalid");
  if (exam.requiredSubjects.length > max) errors.push("More required subjects than subjects per sitting");
  if (exam.timeLimitMinutes <= 0) errors.push("timeLimitMinutes must be positive");

  if (exam.scoring.kind === "utme_scaled") {
    if (exam.scoring.perSubjectMax * exam.subjectsPerSitting.max !== exam.scoring.totalMax) {
      errors.push("totalMax must equal perSubjectMax x subjects per sitting");
    }
  } else {
    const bands = exam.scoring.bands;
    if (bands.length === 0) errors.push("Grade bands are required");
    for (let i = 1; i < bands.length; i++) {
      if (bands[i]!.minPercent >= bands[i - 1]!.minPercent) errors.push("Grade bands must be sorted best-to-worst with decreasing minPercent");
    }
    if (bands.length && bands[bands.length - 1]!.minPercent !== 0) errors.push("The lowest grade band must start at 0%");
    for (const m of exam.scoring.benchmark.mustInclude) if (!codes.has(m)) errors.push(`Benchmark subject ${m} is not offered`);
  }
  return errors;
}

/** Validate a student's chosen subjects for one full sitting. */
export function validateSubjectSelection(exam: ExamConfig, selected: string[]): string[] {
  const errors: string[] = [];
  if (new Set(selected).size !== selected.length) errors.push("Duplicate subjects selected");
  for (const code of selected) if (!exam.subjects.some((x) => x.code === code)) errors.push(`${code} is not available for ${exam.id}`);
  for (const r of exam.requiredSubjects) if (!selected.includes(r)) errors.push(`${r} is compulsory for ${exam.id}`);
  if (selected.length < exam.subjectsPerSitting.min || selected.length > exam.subjectsPerSitting.max) {
    errors.push(`Choose between ${exam.subjectsPerSitting.min} and ${exam.subjectsPerSitting.max} subjects`);
  }
  return errors;
}

/** Total time (minutes) a full-length sitting of the chosen subjects allows. */
export function sittingTimeLimitMinutes(exam: ExamConfig, subjectCount: number): number {
  return exam.timeLimitScope === "subject" ? exam.timeLimitMinutes * subjectCount : exam.timeLimitMinutes;
}

/** Block activating an exam in production while CONFIRM items are open. */
export function assertLaunchReady(exam: ExamConfig): void {
  if (exam.confirm.length > 0) {
    throw new Error(`${exam.id} ${exam.year} has unverified items: ${exam.confirm.join("; ")}`);
  }
  const errors = validateExamConfig(exam);
  if (errors.length) throw new Error(`${exam.id} config invalid: ${errors.join("; ")}`);
}
