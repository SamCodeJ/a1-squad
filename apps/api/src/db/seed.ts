import { DEFAULT_PRICES, SEED_EXAMS, naira } from "@a1/core";
import type { SqlExecutor } from "./migrate";

/**
 * Seed data for local development and the staging environment: exam
 * configuration, subjects, a starter English and Mathematics topic map, policy
 * versions, two staff accounts and a few SAMPLE questions.
 *
 * Idempotent: running it twice changes nothing. The sample questions are
 * written for staging only and are marked in `change_note`; real launch content
 * must come from reviewed past questions via the CMS import.
 */

export const SEED_NOTE = "SEED SAMPLE for staging - replace with reviewed content";

const LATEX_SUBJECTS = new Set(["mathematics", "physics", "chemistry"]);

interface TopicSeed {
  code: string;
  subject: "english" | "mathematics";
  name: string;
  parent?: string;
}

export const SEED_TOPICS: TopicSeed[] = [
  { code: "eng.concord", subject: "english", name: "Concord (subject-verb agreement)" },
  { code: "eng.tenses", subject: "english", name: "Tenses" },
  { code: "eng.vocabulary", subject: "english", name: "Vocabulary: synonyms and antonyms" },
  { code: "eng.lexis", subject: "english", name: "Lexis and structure" },
  { code: "eng.comprehension", subject: "english", name: "Comprehension" },
  { code: "eng.oral", subject: "english", name: "Oral English" },
  { code: "math.number", subject: "mathematics", name: "Number and numeration" },
  { code: "math.algebra", subject: "mathematics", name: "Algebra" },
  { code: "math.quadratics", subject: "mathematics", name: "Quadratic equations", parent: "math.algebra" },
  { code: "math.indices", subject: "mathematics", name: "Indices and logarithms", parent: "math.algebra" },
  { code: "math.geometry", subject: "mathematics", name: "Geometry and mensuration" },
  { code: "math.trigonometry", subject: "mathematics", name: "Trigonometry" },
  { code: "math.statistics", subject: "mathematics", name: "Statistics and probability" },
];

export interface SeedQuestion {
  subject: "english" | "mathematics";
  topic: string;
  difficulty: 1 | 2 | 3 | 4 | 5;
  stem: string;
  options: [string, string, string, string];
  correct: 0 | 1 | 2 | 3;
  solution: string;
  /** One entry per option; the correct one is null. */
  explanations: [string | null, string | null, string | null, string | null];
}

export const SEED_QUESTIONS: SeedQuestion[] = [
  {
    subject: "mathematics", topic: "math.quadratics", difficulty: 3,
    stem: "Solve the equation $x^2 - 5x + 6 = 0$.",
    options: ["$x = 2$ or $x = 3$", "$x = -2$ or $x = -3$", "$x = 1$ or $x = 6$", "$x = -1$ or $x = -6$"], correct: 0,
    solution: "Factorise: $(x-2)(x-3)=0$, so $x-2=0$ or $x-3=0$. Hence $x=2$ or $x=3$.",
    explanations: [null, "These roots belong to $x^2+5x+6=0$; the signs are reversed.", "$1\\times 6 = 6$ but $1+6 = 7$, not $5$.", "Both roots are negative, but the middle term needs a positive sum of roots $5$."],
  },
  {
    subject: "mathematics", topic: "math.indices", difficulty: 2,
    stem: "Simplify $2^3 \\times 2^4$.",
    options: ["$2^7$", "$2^{12}$", "$4^7$", "$4^{12}$"], correct: 0,
    solution: "When multiplying powers of the same base, add the indices: $2^3\\times 2^4 = 2^{3+4} = 2^7$.",
    explanations: [null, "You multiplied the indices; for multiplication you add them.", "The base stays $2$; it does not become $4$.", "The base stays $2$ and the indices are added, not multiplied."],
  },
  {
    subject: "mathematics", topic: "math.number", difficulty: 2,
    stem: "Evaluate $\\dfrac{3}{4} + \\dfrac{2}{5}$.",
    options: ["$\\dfrac{5}{9}$", "$\\dfrac{23}{20}$", "$\\dfrac{6}{20}$", "$\\dfrac{25}{20}$"], correct: 1,
    solution: "Use the common denominator $20$: $\\dfrac{15}{20}+\\dfrac{8}{20}=\\dfrac{23}{20}$.",
    explanations: ["You added the tops and the bottoms separately, which is not allowed.", null, "You multiplied the numerators and left the denominator wrong; first make the denominators equal.", "$\\dfrac{25}{20}$ would need $\\dfrac{10}{20}$ for the second fraction; $\\dfrac{2}{5}=\\dfrac{8}{20}$."],
  },
  {
    subject: "mathematics", topic: "math.geometry", difficulty: 2,
    stem: "Find the area of a circle of radius $7\\text{ cm}$. (Take $\\pi = \\dfrac{22}{7}$.)",
    options: ["$44\\text{ cm}^2$", "$154\\text{ cm}^2$", "$308\\text{ cm}^2$", "$49\\text{ cm}^2$"], correct: 1,
    solution: "Area $=\\pi r^2 = \\dfrac{22}{7}\\times 7\\times 7 = 22\\times 7 = 154\\text{ cm}^2$.",
    explanations: ["$44$ is the circumference $2\\pi r$, not the area.", null, "You used $2\\pi r^2$; the area formula is $\\pi r^2$.", "$49$ is $r^2$; you forgot to multiply by $\\pi$."],
  },
  {
    subject: "mathematics", topic: "math.statistics", difficulty: 1,
    stem: "Find the mean of $2, 4, 6, 8, 10$.",
    options: ["$5$", "$6$", "$7$", "$30$"], correct: 1,
    solution: "Mean $=\\dfrac{2+4+6+8+10}{5}=\\dfrac{30}{5}=6$.",
    explanations: ["$5$ is the number of values, not the mean.", null, "$7$ is not the average of these values.", "$30$ is the sum; divide by the number of values to get the mean."],
  },
  {
    subject: "mathematics", topic: "math.algebra", difficulty: 1,
    stem: "If $2x + 3 = 11$, find $x$.",
    options: ["$3$", "$4$", "$5$", "$7$"], correct: 1,
    solution: "Subtract $3$ from both sides: $2x = 8$. Divide by $2$: $x = 4$.",
    explanations: ["If $x=3$ then $2x+3=9$, not $11$.", null, "If $x=5$ then $2x+3=13$, not $11$.", "$7$ would be $11-3-1$; you must divide $8$ by $2$."],
  },
  {
    subject: "english", topic: "eng.concord", difficulty: 2,
    stem: "Choose the option that best completes the sentence: Each of the boys ____ a book.",
    options: ["have", "has", "are having", "were"], correct: 1,
    solution: "\"Each\" is singular, so it takes a singular verb: \"Each of the boys has a book.\"",
    explanations: ["\"Have\" is plural; \"each\" is singular.", null, "\"Are having\" is plural and the wrong tense for ownership.", "\"Were\" is plural past and does not fit the meaning."],
  },
  {
    subject: "english", topic: "eng.tenses", difficulty: 3,
    stem: "By the time we arrived at the stadium, the match ____ .",
    options: ["already started", "had already started", "has already started", "was already start"], correct: 1,
    solution: "\"By the time we arrived\" (past) needs the past perfect for an earlier action: \"had already started\".",
    explanations: ["The simple past does not show that the match began before we arrived.", null, "The present perfect links to now, but the sentence is about the past.", "\"Was already start\" is ungrammatical."],
  },
  {
    subject: "english", topic: "eng.vocabulary", difficulty: 2,
    stem: "Choose the word that is closest in meaning to the underlined word: The old man was known for his benevolent nature.",
    options: ["kind", "cruel", "careless", "clever"], correct: 0,
    solution: "\"Benevolent\" means well-meaning and kind.",
    explanations: [null, "\"Cruel\" is the opposite of benevolent.", "\"Careless\" means not careful; it does not match.", "\"Clever\" means intelligent, not kind."],
  },
  {
    subject: "english", topic: "eng.concord", difficulty: 3,
    stem: "Neither the teacher nor the students ____ present at the assembly.",
    options: ["was", "is", "were", "has been"], correct: 2,
    solution: "With \"neither ... nor\", the verb agrees with the noun nearest to it. \"Students\" is plural, so use \"were\".",
    explanations: ["\"Was\" is singular; the nearest noun \"students\" is plural.", "\"Is\" is singular present; the noun is plural and the sentence is past.", null, "\"Has been\" is singular; the nearest noun is plural."],
  },
  {
    subject: "english", topic: "eng.vocabulary", difficulty: 2,
    stem: "Choose the word that is opposite in meaning to the underlined word: The museum keeps many ancient tools.",
    options: ["old", "modern", "ancestral", "historic"], correct: 1,
    solution: "\"Ancient\" means very old; its opposite is \"modern\".",
    explanations: ["\"Old\" is a synonym of ancient.", null, "\"Ancestral\" relates to ancestors, close to ancient in meaning.", "\"Historic\" relates to history, close in meaning to ancient."],
  },
  {
    subject: "english", topic: "eng.lexis", difficulty: 1,
    stem: "Choose the option that best completes the sentence: She is very good ____ Mathematics.",
    options: ["in", "at", "on", "with"], correct: 1,
    solution: "The correct preposition after \"good\" for a skill is \"at\": \"good at Mathematics\".",
    explanations: ["\"Good in\" is not the standard collocation for a skill.", null, "\"Good on\" is not used for a school subject.", "\"Good with\" is used for people or tools, not subjects."],
  },
];

async function one<T>(db: SqlExecutor, sql: string, params: unknown[] = []): Promise<T | undefined> {
  return (await db.query<T>(sql, params)).rows[0];
}

async function ensureUser(db: SqlExecutor, email: string, nickname: string, role: string): Promise<string> {
  let u = await one<{ id: string }>(db, "SELECT id FROM users WHERE lower(email) = lower($1) AND deleted_at IS NULL", [email]);
  if (!u) {
    u = (await one<{ id: string }>(db, "INSERT INTO users (email, nickname, status) VALUES ($1,$2,'active') RETURNING id", [email, nickname]))!;
  }
  await db.query(
    `INSERT INTO user_roles (user_id, role, verified_at) VALUES ($1,$2, now())
     ON CONFLICT DO NOTHING`,
    [u.id, role],
  );
  return u.id;
}

export interface SeedSummary {
  exams: number;
  editions: number;
  subjects: number;
  topics: number;
  questions: number;
}

export async function seed(db: SqlExecutor): Promise<SeedSummary> {
  // subjects
  const subjects = new Map<string, string>();
  for (const e of SEED_EXAMS) for (const s of e.subjects) subjects.set(s.code, s.name);
  for (const [code, name] of subjects) {
    await db.query("INSERT INTO subjects (code, name, uses_latex) VALUES ($1,$2,$3) ON CONFLICT (code) DO NOTHING", [code, name, LATEX_SUBJECTS.has(code)]);
  }

  // exams, editions (config is data), syllabus versions
  const syllabus = new Map<string, string>();
  for (const e of SEED_EXAMS) {
    await db.query("INSERT INTO exams (code, name) VALUES ($1,$2) ON CONFLICT (code) DO NOTHING", [e.id, e.name]);
    const exam = (await one<{ id: string }>(db, "SELECT id FROM exams WHERE code = $1", [e.id]))!;
    const config = {
      subjects: e.subjects,
      requiredSubjects: e.requiredSubjects,
      subjectsPerSitting: e.subjectsPerSitting,
      timeLimitMinutes: e.timeLimitMinutes,
      timeLimitScope: e.timeLimitScope,
      scoring: e.scoring,
      diagnosticFraction: 0.25,
      confirm: e.confirm,
    };
    await db.query(
      `INSERT INTO exam_editions (exam_id, year, active, status, config) VALUES ($1,$2,$3,'draft',$4::jsonb)
       ON CONFLICT (exam_id, year) DO NOTHING`,
      [exam.id, e.year, e.active, JSON.stringify(config)],
    );
    await db.query("INSERT INTO syllabus_versions (exam_id, year, status) VALUES ($1,$2,'draft') ON CONFLICT (exam_id, year) DO NOTHING", [exam.id, e.year]);
    const sv = (await one<{ id: string }>(db, "SELECT id FROM syllabus_versions WHERE exam_id = $1 AND year = $2", [exam.id, e.year]))!;
    syllabus.set(e.id, sv.id);
  }

  // starter topic map for UTME and WASSCE
  for (const exam of ["UTME", "WASSCE"]) {
    const svId = syllabus.get(exam)!;
    let order = 0;
    for (const t of SEED_TOPICS.filter((x) => !x.parent)) {
      await db.query("INSERT INTO topics (syllabus_version_id, subject, code, name, sort_order) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (syllabus_version_id, code) DO NOTHING", [svId, t.subject, t.code, t.name, order++]);
    }
    for (const t of SEED_TOPICS.filter((x) => x.parent)) {
      const parent = (await one<{ id: string }>(db, "SELECT id FROM topics WHERE syllabus_version_id = $1 AND code = $2", [svId, t.parent]))!;
      await db.query("INSERT INTO topics (syllabus_version_id, subject, parent_id, code, name, sort_order) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (syllabus_version_id, code) DO NOTHING", [svId, t.subject, parent.id, t.code, t.name, order++]);
    }
  }
  // example prerequisite link: quadratics need algebra basics
  const utmeSv = syllabus.get("UTME")!;
  await db.query(
    `INSERT INTO topic_prerequisites (topic_id, prerequisite_topic_id)
     SELECT q.id, i.id FROM topics q, topics i
     WHERE q.syllabus_version_id = $1 AND i.syllabus_version_id = $1 AND q.code = 'math.quadratics' AND i.code = 'math.indices'
     ON CONFLICT DO NOTHING`,
    [utmeSv],
  );

  // policy versions (placeholders until legal review)
  for (const kind of ["privacy", "terms", "results_sharing"]) {
    await db.query("INSERT INTO policy_versions (kind, version) VALUES ($1,'2027-draft') ON CONFLICT (kind, version) DO NOTHING", [kind]);
  }

  // placeholder prices and seasons so staging works. [CONFIRM] with Readefined: real prices and real exam dates
  // are entered in the CMS (permissions admin:pricing:write and admin:plans:write).
  for (const [plan, p] of Object.entries(DEFAULT_PRICES)) {
    await db.query("INSERT INTO plan_prices (plan, name, amount_kobo, duration_days) VALUES ($1,$2,$3,$4) ON CONFLICT (plan) DO NOTHING", [plan, p.name, p.amountKobo, p.durationDays]);
  }
  await db.query(
    `INSERT INTO seasons (exam_edition_id, starts_on, ends_on, early_bird_until, early_bird_price_kobo)
     SELECT e.id, make_date(e.year - 1, 9, 1), make_date(e.year, 6, 30), make_date(e.year - 1, 12, 31), $1
     FROM exam_editions e WHERE e.active AND NOT EXISTS (SELECT 1 FROM seasons s WHERE s.exam_edition_id = e.id)`,
    [naira(5000)],
  );

  // staff accounts (OTP/email login in staging; no password is seeded)
  const admin = await ensureUser(db, "admin@a1squad.example", "SeedAdmin", "platform_admin");
  const reviewer = await ensureUser(db, "reviewer@a1squad.example", "SeedReviewer", "content_reviewer");

  // sample questions: authored by admin, approved by a DIFFERENT person (reviewer)
  const examRows = (await db.query<{ id: string; code: string }>("SELECT id, code FROM exams WHERE code IN ('UTME','WASSCE')")).rows;
  for (const q of SEED_QUESTIONS) {
    const exists = await one(db, "SELECT 1 FROM question_versions WHERE stem = $1 AND change_note = $2", [q.stem, SEED_NOTE]);
    if (exists) continue;
    const topic = (await one<{ id: string }>(db, "SELECT id FROM topics WHERE syllabus_version_id = $1 AND code = $2", [utmeSv, q.topic]))!;
    const question = (await one<{ id: string }>(db, "INSERT INTO questions (created_by) VALUES ($1) RETURNING id", [admin]))!;
    const version = (await one<{ id: string }>(
      db,
      `INSERT INTO question_versions
         (question_id, version, subject, topic_id, difficulty, source_type, stem, options, correct_index,
          worked_solution, option_explanations, status, author_id, reviewer_id, reviewed_at, change_note)
       VALUES ($1,1,$2,$3,$4,'original',$5,$6::jsonb,$7,$8,$9::jsonb,'approved',$10,$11,now(),$12) RETURNING id`,
      [question.id, q.subject, topic.id, q.difficulty, q.stem, JSON.stringify(q.options), q.correct, q.solution, JSON.stringify(q.explanations), admin, reviewer, SEED_NOTE],
    ))!;
    for (const e of examRows) await db.query("INSERT INTO question_exams (question_version_id, exam_id) VALUES ($1,$2) ON CONFLICT DO NOTHING", [version.id, e.id]);
  }

  const count = async (table: string) => Number((await one<{ n: string }>(db, `SELECT count(*)::text AS n FROM ${table}`))!.n);
  return {
    exams: await count("exams"),
    editions: await count("exam_editions"),
    subjects: await count("subjects"),
    topics: await count("topics"),
    questions: await count("question_versions"),
  };
}
