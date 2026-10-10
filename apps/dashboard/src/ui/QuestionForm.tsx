"use client";

import { useState } from "react";
import { ExamCode } from "@a1/client";
import { useAction } from "../lib/hooks";
import { MathPreview } from "./MathPreview";
import { Banner, Button, Chip, Field } from "./ui";

const EXAMS: ExamCode[] = ["UTME", "WASSCE", "NECO", "POST_UTME"];

export interface QuestionBody {
  examCodes: ExamCode[];
  subject: string;
  topicId: string;
  difficulty: 1 | 2 | 3 | 4 | 5;
  source: { type: "original" } | { type: "past_question"; year: number };
  stem: string;
  options: string[];
  correctIndex: number;
  workedSolution?: string;
  optionExplanations?: (string | null)[];
}

export function QuestionForm({ title, initial, onSave }: { title: string; initial?: Partial<QuestionBody>; onSave: (body: QuestionBody) => Promise<void> }) {
  const [examCodes, setExamCodes] = useState<ExamCode[]>(initial?.examCodes ?? ["UTME"]);
  const [subject, setSubject] = useState(initial?.subject ?? "mathematics");
  const [topicId, setTopicId] = useState(initial?.topicId ?? "");
  const [difficulty, setDifficulty] = useState<1 | 2 | 3 | 4 | 5>(initial?.difficulty ?? 3);
  const [year, setYear] = useState("");
  const [stem, setStem] = useState(initial?.stem ?? "");
  const [options, setOptions] = useState<string[]>(initial?.options ?? ["", "", "", ""]);
  const [correctIndex, setCorrectIndex] = useState(initial?.correctIndex ?? 0);
  const [worked, setWorked] = useState(initial?.workedSolution ?? "");
  const [explanations, setExplanations] = useState<(string | null)[]>(initial?.optionExplanations ?? ["", "", "", ""]);

  const toggleExam = (e: ExamCode) => setExamCodes((cur) => (cur.includes(e) ? cur.filter((x) => x !== e) : [...cur, e]));
  const save = useAction(async () => {
    await onSave({
      examCodes,
      subject,
      topicId,
      difficulty,
      source: year ? { type: "past_question", year: Number(year) } : { type: "original" },
      stem,
      options,
      correctIndex,
      workedSolution: worked || undefined,
      optionExplanations: explanations,
    });
  });

  return (
    <div className="stack">
      <h2>{title}</h2>
      <div className="row">
        {EXAMS.map((e) => (
          <Chip key={e} label={e} selected={examCodes.includes(e)} onClick={() => toggleExam(e)} />
        ))}
      </div>
      <Field label="Subject code" value={subject} onChange={(e) => setSubject(e.currentTarget.value)} />
      <Field label="Topic id" value={topicId} onChange={(e) => setTopicId(e.currentTarget.value)} help="Copy from Topics." />
      <div className="row">
        {([1, 2, 3, 4, 5] as const).map((d) => (
          <Chip key={d} label={`Difficulty ${d}`} selected={difficulty === d} onClick={() => setDifficulty(d)} />
        ))}
      </div>
      <Field label="Past-question year (leave blank if original)" value={year} onChange={(e) => setYear(e.currentTarget.value)} />
      <Field label="Stem (Markdown + $LaTeX$)" multiline value={stem} onChange={(e) => setStem(e.currentTarget.value)} />
      <CardPreview label="Stem preview" text={stem} />
      {options.map((o, i) => (
        <div key={i} className="stack">
          <Field
            label={`Option ${String.fromCharCode(65 + i)}${i === correctIndex ? " (correct)" : ""}`}
            multiline
            value={o}
            onChange={(e) => setOptions((cur) => cur.map((x, j) => (j === i ? e.currentTarget.value : x)))}
          />
          <Button kind="ghost" onClick={() => setCorrectIndex(i)}>
            Mark as correct
          </Button>
          <CardPreview label="Preview" text={o} />
          <Field
            label="Why this option (optional)"
            value={explanations[i] ?? ""}
            onChange={(e) => setExplanations((cur) => cur.map((x, j) => (j === i ? e.currentTarget.value : x)))}
          />
        </div>
      ))}
      <Button kind="secondary" onClick={() => { setOptions((o) => [...o, ""]); setExplanations((x) => [...x, ""]); }}>
        Add a fifth option
      </Button>
      <Field label="Worked solution" multiline value={worked} onChange={(e) => setWorked(e.currentTarget.value)} />
      <CardPreview label="Solution preview" text={worked} />
      {save.error ? <Banner kind="error" text={save.error} /> : null}
      <Button onClick={() => void save.run()} busy={save.busy} disabled={!stem || !topicId || options.filter(Boolean).length < 4}>
        Save draft
      </Button>
    </div>
  );
}

function CardPreview({ label, text }: { label: string; text: string }) {
  return (
    <div className="card">
      <p className="muted small">{label}</p>
      <MathPreview text={text} />
    </div>
  );
}
