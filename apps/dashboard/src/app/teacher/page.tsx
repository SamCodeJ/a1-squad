"use client";

import Link from "next/link";
import { useState } from "react";
import { Doc, ExamCode } from "@a1/client";
import { api } from "../../lib/api";
import { useAction, useAsync } from "../../lib/hooks";
import { Banner, Button, Card, Chip, Field, Load } from "../../ui/ui";

const EXAMS: ExamCode[] = ["UTME", "WASSCE", "NECO", "POST_UTME"];

export default function TeacherHome() {
  const classes = useAsync(() => api.classes.mine(), []);
  const [name, setName] = useState("");
  const [exam, setExam] = useState<ExamCode>("UTME");
  const create = useAction(async () => {
    await api.classes.create({ name: name.trim(), exam });
    setName("");
    await classes.reload();
  });

  return (
    <div className="stack">
      <Card title="New class">
        <Field label="Class name" value={name} onChange={(e) => setName(e.currentTarget.value)} />
        <div className="row">
          {EXAMS.map((e) => (
            <Chip key={e} label={e} selected={exam === e} onClick={() => setExam(e)} />
          ))}
        </div>
        {create.error ? <Banner kind="error" text={create.error} /> : null}
        <Button onClick={() => void create.run()} busy={create.busy} disabled={name.trim().length < 2}>
          Create class
        </Button>
      </Card>
      <Load state={classes}>
        {(list) => {
          const rows = Array.isArray(list) ? list : (list as { classes?: Doc[] }).classes ?? [];
          if (rows.length === 0) return <p className="muted">No classes yet. Create one and share the join code with students.</p>;
          return rows.map((c: Doc) => (
            <Card key={c.id} title={c.name}>
              <p className="muted">{c.exam}</p>
              <Link href={`/teacher/class/${c.id}`}>Open</Link>
            </Card>
          ));
        }}
      </Load>
    </div>
  );
}
