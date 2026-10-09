import { describe, expect, it } from "vitest";
import {
  ImportContext,
  SEED_EXAMS,
  buildPreview,
  detectTextFormat,
  importSummary,
  parseCsv,
  parseFormatA,
  parseFormatB,
  parseTabular,
  splitCategory,
} from "../src";

const TOPICS: Record<string, Record<string, string>> = {
  mathematics: { "quadratic equations": "math.quadratics", algebra: "math.algebra", "math.quadratics": "math.quadratics" },
  english: { concord: "eng.concord", "english.concord": "eng.concord", "eng.concord": "eng.concord" },
};

let n = 0;
const ctx = (over: Partial<ImportContext> = {}): ImportContext => ({
  exams: SEED_EXAMS,
  defaultExamIds: ["UTME", "WASSCE"],
  authorId: "admin-1",
  now: new Date("2027-01-10T10:00:00Z"),
  newId: () => `q-${++n}`,
  resolveTopic: (subject, { code, text }) => {
    const map = TOPICS[subject] ?? {};
    return (code && map[code.toLowerCase()]) || (text && map[text.toLowerCase()]) || null;
  },
  ...over,
});

describe("Readefined format A", () => {
  const sample = `
CATEGORY: Mathematics / Quadratic Equations
DIFFICULTY: MEDIUM
Question 1. Solve $x^2 - 5x + 6 = 0$.
A) $x = 2, 3$   B) $x = -2, -3$   C) $x = 1, 6$   D) $x = -1, -6$
Correct Answer: A

Question 2. The roots of a quadratic equation are 2 and -3.
Find the equation.
A) x^2 + x - 6 = 0
B) x^2 - x - 6 = 0
C) x^2 + x + 6 = 0
D) x^2 - x + 6 = 0
Correct Answer: a

DIFFICULTY: HARD
Question 3. Another one
A) one B) two C) three D) four
Correct Answer: D) four
`;

  it("detects the format", () => expect(detectTextFormat(sample)).toBe("readefined_a"));

  it("parses inline and line-per-option layouts, multi-line stems and headers", () => {
    const items = parseFormatA(sample);
    expect(items).toHaveLength(3);
    expect(items[0]).toMatchObject({ categoryText: "Mathematics / Quadratic Equations", difficulty: 3, correctIndex: 0, parseErrors: [] });
    expect(items[0]!.options).toEqual(["$x = 2, 3$", "$x = -2, -3$", "$x = 1, 6$", "$x = -1, -6$"]);
    expect(items[1]!.stem).toBe("The roots of a quadratic equation are 2 and -3.\nFind the equation.");
    expect(items[1]!.options).toHaveLength(4);
    expect(items[1]!.correctIndex).toBe(0);
    expect(items[2]).toMatchObject({ difficulty: 4, correctIndex: 3 });
  });

  it("reports structural problems per question without stopping the file", () => {
    const items = parseFormatA(`CATEGORY: English / Concord
Question 1. Missing answer
A) a B) b C) c D) d

Question 2. Bad letter
A) a B) b C) c D) d
Correct Answer: Z

DIFFICULTY: IMPOSSIBLE
Question 3. Bad difficulty
A) a B) b C) c D) d
Correct Answer: B`);
    expect(items[0]!.parseErrors).toContain("Missing 'Correct Answer:' line");
    expect(items[1]!.parseErrors[0]).toMatch(/does not match an option/);
    expect(items[2]!.parseErrors[0]).toMatch(/Unknown difficulty/);
    expect(items[2]!.correctIndex).toBe(1);
  });

  it("splitCategory handles common separators", () => {
    expect(splitCategory("Mathematics / Quadratic Equations")).toEqual({ subject: "Mathematics", topic: "Quadratic Equations" });
    expect(splitCategory("English: Concord")).toEqual({ subject: "English", topic: "Concord" });
    expect(splitCategory("Maths")).toEqual({ subject: "Maths", topic: undefined });
  });
});

describe("Readefined format B", () => {
  const block = (answerPos: number) => {
    const lines = ["Option:wrong one", "Option:wrong two", "Option:wrong three"];
    lines.splice(answerPos, 0, "Answer:the right one");
    return `Question:\nContent:Which is correct?\n${lines.join("\n")}\n`;
  };

  it("detects the format", () => expect(detectTextFormat(block(0))).toBe("readefined_b"));

  it.each([0, 1, 2, 3])("the Answer line at position %i sets the correct option index", (pos) => {
    const [q] = parseFormatB(block(pos));
    expect(q!.options).toHaveLength(4);
    expect(q!.correctIndex).toBe(pos);
    expect(q!.options[pos]).toBe("the right one");
    expect(q!.parseErrors).toEqual([]);
  });

  it("parses several blocks, multi-line content and optional metadata", () => {
    const items = parseFormatB(`Question:
Category: English / Concord
Difficulty: EASY
Content:Choose the correct verb:
Each of the boys ___ here.
Option:are
Answer:is
Option:were
Option:be
Explanation: Each takes a singular verb.

Question:
Content:Second?
Answer:yes
Option:no
Option:maybe
Option:never`);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ categoryText: "English / Concord", difficulty: 2, correctIndex: 1, workedSolution: "Each takes a singular verb." });
    expect(items[0]!.stem).toBe("Choose the correct verb:\nEach of the boys ___ here.");
    expect(items[1]!.correctIndex).toBe(0);
  });

  it("flags missing or duplicate Answer lines and missing content", () => {
    const [a] = parseFormatB("Question:\nContent:x\nOption:a\nOption:b\nOption:c\nOption:d");
    expect(a!.parseErrors).toContain("Missing 'Answer:' line");
    const [b] = parseFormatB("Question:\nContent:x\nAnswer:a\nAnswer:b\nOption:c\nOption:d");
    expect(b!.parseErrors).toContain("More than one 'Answer:' line");
    const [c] = parseFormatB("Question:\nAnswer:a\nOption:b\nOption:c\nOption:d");
    expect(c!.parseErrors).toContain("Missing 'Content:' line");
  });
});

describe("CSV / tabular", () => {
  const header = "exam_codes,subject,topic_code,topic,prerequisite_topic_codes,difficulty,source_type,source_year,stem,option_a,option_b,option_c,option_d,option_e,correct,worked_solution,explanation_a,explanation_b,explanation_c,explanation_d,explanation_e";

  it("parses RFC 4180 quoting, embedded commas, quotes and newlines, and a BOM", () => {
    const rows = parseCsv('\uFEFFa,b,c\n1,"x, y","say ""hi"""\n2,"line1\nline2",z\r\n\r\n');
    expect(rows).toEqual([
      ["a", "b", "c"],
      ["1", "x, y", 'say "hi"'],
      ["2", "line1\nline2", "z"],
    ]);
  });

  it("maps every content-model column", () => {
    const csv = `${header}
UTME;WASSCE,Mathematics,math.quadratics,,algebra.factorising;algebra.basics,4,past_question,2019,"Solve $x^2-5x+6=0$","$x=2,3$","$x=-2,-3$","$x=1,6$","$x=-1,-6$",,A,"Factorise: $(x-2)(x-3)=0$",,Signs reversed,Sum is 7,Both wrong,
`;
    const { items, headerErrors } = parseTabular(parseCsv(csv));
    expect(headerErrors).toEqual([]);
    expect(items[0]).toMatchObject({
      rowNo: 2,
      examCodes: ["UTME", "WASSCE"],
      subjectText: "Mathematics",
      topicCode: "math.quadratics",
      prerequisiteTopicCodes: ["algebra.factorising", "algebra.basics"],
      difficulty: 4,
      sourceType: "past_question",
      sourceYear: 2019,
      correctIndex: 0,
      workedSolution: "Factorise: $(x-2)(x-3)=0$",
      parseErrors: [],
    });
    expect(items[0]!.options).toHaveLength(4);
    expect(items[0]!.optionExplanations).toEqual([null, "Signs reversed", "Sum is 7", "Both wrong"]);
  });

  it("supports 5 options", () => {
    const { items } = parseTabular(parseCsv("subject,stem,option_a,option_b,option_c,option_d,option_e,correct\nenglish,s,1,2,3,4,5,E"));
    expect(items[0]!.options).toHaveLength(5);
    expect(items[0]!.correctIndex).toBe(4);
  });

  it("reports missing required columns and per-row problems", () => {
    expect(parseTabular(parseCsv("subject,stem\nx,y")).headerErrors).toContain('Missing required column "option_a"');
    const { items } = parseTabular(parseCsv("subject,stem,option_a,option_b,option_d,correct,difficulty,source_year\nenglish,s,1,2,4,Q,9,abc"));
    expect(items[0]!.parseErrors.join("|")).toMatch(/option_d is filled but an earlier option is empty/);
    expect(items[0]!.parseErrors.join("|")).toMatch(/does not match an option/);
    expect(items[0]!.parseErrors.join("|")).toMatch(/Unknown difficulty/);
    expect(items[0]!.parseErrors.join("|")).toMatch(/source_year/);
  });
});

describe("preview and validation", () => {
  const good = `CATEGORY: Mathematics / Quadratic Equations
DIFFICULTY: MEDIUM
Question 1. Solve $x^2 - 5x + 6 = 0$.
A) $x = 2, 3$ B) $x = -2, -3$ C) $x = 1, 6$ D) $x = -1, -6$
Correct Answer: A
`;

  it("valid rows become DRAFT questions with history and no reviewer", () => {
    const rows = buildPreview(parseFormatA(good), ctx());
    expect(rows[0]!.valid).toBe(true);
    expect(rows[0]!.question).toMatchObject({
      status: "draft",
      subject: "mathematics",
      topicId: "math.quadratics",
      difficulty: 3,
      correctOption: 0,
      authorId: "admin-1",
      reviewerId: null,
      examIds: ["UTME", "WASSCE"],
      version: 1,
    });
    expect(rows[0]!.question!.history[0]).toMatchObject({ toStatus: "draft" });
    expect(importSummary(rows)).toEqual({ total: 1, valid: 1, invalid: 0, withWarnings: 0 });
  });

  it("imports can never create approved content", () => {
    const rows = buildPreview(parseFormatB("Question:\nContent:x\nAnswer:a\nOption:b\nOption:c\nOption:d\nCategory: english / concord"), ctx());
    expect(rows.every((r) => r.question?.status === "draft")).toBe(true);
  });

  it("reports unknown subjects and topics and keeps the row out of the commit set", () => {
    const rows = buildPreview(
      parseFormatA(`CATEGORY: Astrology / Stars\nQuestion 1. x\nA) a B) b C) c D) d\nCorrect Answer: A\nCATEGORY: Maths / Calculus\nQuestion 2. y\nA) a B) b C) c D) d\nCorrect Answer: A`),
      ctx(),
    );
    expect(rows[0]!.errors).toContain('Unknown subject "Astrology"');
    expect(rows[1]!.errors.join()).toMatch(/Topic "Calculus" is not in the syllabus map/);
    expect(rows.every((r) => !r.valid && r.question === undefined)).toBe(true);
    expect(importSummary(rows).invalid).toBe(2);
  });

  it("applies the exam option-count rule (4 vs 5) and LaTeX checks", () => {
    const three = buildPreview(parseFormatB("Question:\nContent:x\nAnswer:a\nOption:b\nOption:c\nCategory: english / concord"), ctx());
    expect(three[0]!.errors.join()).toMatch(/needs 4 options/);
    const badLatex = buildPreview(parseFormatA("CATEGORY: Mathematics / Algebra\nQuestion 1. Find $x^{2\nA) 1 B) 2 C) 3 D) 4\nCorrect Answer: A"), ctx());
    expect(badLatex[0]!.errors.join()).toMatch(/Unbalanced/);
  });

  it("warns about duplicates and missing difficulty; past questions need a year", () => {
    const rows = buildPreview(
      [
        ...parseFormatB("Question:\nContent:Same stem\nAnswer:a\nOption:b\nOption:c\nOption:d\nCategory: english / concord"),
        ...parseFormatB("Question:\nContent:  same   STEM \nAnswer:a\nOption:b\nOption:c\nOption:d\nCategory: english / concord"),
      ],
      ctx(),
    );
    expect(rows[0]!.warnings).toContain("No difficulty given; defaulting to 3 for the reviewer to adjust");
    expect(rows[1]!.warnings.join()).toMatch(/Possible duplicate of row/);
    const csv = parseTabular(parseCsv("subject,topic_code,stem,option_a,option_b,option_c,option_d,correct,source_type\nenglish,eng.concord,s,1,2,3,4,A,past_question")).items;
    expect(buildPreview(csv, ctx())[0]!.errors).toContain("Past question needs a valid year");
  });

  it("csv rows can pin exams and are resolved by topic code", () => {
    const csv = parseTabular(parseCsv("exam_codes,subject,topic_code,stem,option_a,option_b,option_c,option_d,correct\nWASSCE,english,eng.concord,s,1,2,3,4,B")).items;
    const [row] = buildPreview(csv, ctx());
    expect(row!.valid).toBe(true);
    expect(row!.question!.examIds).toEqual(["WASSCE"]);
    expect(row!.question!.correctOption).toBe(1);
  });
});
