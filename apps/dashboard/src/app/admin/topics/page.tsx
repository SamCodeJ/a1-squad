"use client";

import { useState } from "react";
import { ExamCode } from "@a1/client";
import { api } from "../../../lib/api";
import { useAction, useAsync } from "../../../lib/hooks";
import { Banner, Button, Card, Chip, Field, Load } from "../../../ui/ui";

const EXAMS: ExamCode[] = ["UTME", "WASSCE", "NECO", "POST_UTME"];

export default function Topics() {
  const [exam, setExam] = useState<ExamCode>("UTME");
  const topics = useAsync(() => api.admin.topics(exam), [exam]);
  const [subject, setSubject] = useState("mathematics");
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const add = useAction(async () => {
    await api.admin.addTopic(exam, { subject, code, name });
    setCode("");
    setName("");
    await topics.reload();
  });

  return (
    <div className="stack">
      <div className="row">
        {EXAMS.map((e) => (
          <Chip key={e} label={e} selected={exam === e} onClick={() => setExam(e)} />
        ))}
      </div>
      <Card title="Add a topic">
        <Field label="Subject" value={subject} onChange={(e) => setSubject(e.currentTarget.value)} />
        <Field label="Code" value={code} onChange={(e) => setCode(e.currentTarget.value)} />
        <Field label="Name" value={name} onChange={(e) => setName(e.currentTarget.value)} />
        {add.error ? <Banner kind="error" text={add.error} /> : null}
        <Button onClick={() => void add.run()} busy={add.busy} disabled={code.length < 2 || name.length < 2}>
          Add
        </Button>
      </Card>
      <Load state={topics}>
        {(list) => {
          const rows = Array.isArray(list) ? list : [];
          return (
            <Card title="Topic map">
              <p className="muted">Copy an id into a question. Weights are the share of marks.</p>
              <pre className="small">{JSON.stringify(rows, null, 2)}</pre>
            </Card>
          );
        }}
      </Load>
    </div>
  );
}
