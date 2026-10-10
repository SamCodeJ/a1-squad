import { useState } from "react";
import { api } from "../lib/api";
import { useAction } from "../lib/hooks";
import { Button } from "./Button";
import { Chip, Field } from "./Field";
import { Card, Row } from "./layout";
import { T } from "./Text";

const CATEGORIES: { value: string; label: string }[] = [
  { value: "wrong_answer", label: "The answer looks wrong" },
  { value: "typo", label: "Spelling or typing mistake" },
  { value: "unclear", label: "The question is unclear" },
  { value: "image_problem", label: "A picture is missing or wrong" },
  { value: "inappropriate", label: "Something inappropriate" },
  { value: "other", label: "Something else" },
];

/** "Report an error" for a question. Reports go to a reviewer; a question that is really wrong is withdrawn. */
export function ReportQuestion({ questionId }: { questionId: string }) {
  const [open, setOpen] = useState(false);
  const [category, setCategory] = useState<string | null>(null);
  const [detail, setDetail] = useState("");
  const [done, setDone] = useState(false);
  const send = useAction(async () => {
    if (!category) return;
    await api.practice.reportQuestion(questionId, { category, detail: detail.trim() || undefined });
    setDone(true);
  });

  if (done) return <T tone="secondary">Thank you. A reviewer will check this question.</T>;
  if (!open) return <Button label="Report a problem with this question" kind="ghost" small onPress={() => setOpen(true)} />;
  return (
    <Card>
      <T bold>What is wrong?</T>
      <Row wrap>
        {CATEGORIES.map((c) => (
          <Chip key={c.value} label={c.label} selected={category === c.value} onPress={() => setCategory(c.value)} />
        ))}
      </Row>
      <Field label="Tell us more (optional)" value={detail} onChangeText={setDetail} multiline maxLength={1000} />
      {send.error ? <T tone="error">{send.error}</T> : null}
      <Row>
        <Button label="Send report" onPress={() => void send.run()} busy={send.busy} disabled={!category} />
        <Button label="Cancel" kind="ghost" onPress={() => setOpen(false)} />
      </Row>
    </Card>
  );
}
