"use client";

import { useState } from "react";
import { Doc } from "@a1/client";
import { api } from "../../../lib/api";
import { useAction, useAsync } from "../../../lib/hooks";
import { Banner, Button, Card, Field, Load, Select, Table } from "../../../ui/ui";

export default function Cutoffs() {
  const cutoffs = useAsync(() => api.admin.cutoffs(), []);
  const institutions = useAsync(() => api.admin.institutions(), []);
  const courses = useAsync(() => api.admin.courses(), []);
  const [instName, setInstName] = useState("");
  const [courseName, setCourseName] = useState("");
  const [institutionId, setInstitutionId] = useState("");
  const [courseId, setCourseId] = useState("");
  const [exam, setExam] = useState("UTME");
  const [year, setYear] = useState("2026");
  const [minScore, setMinScore] = useState("200");
  const [source, setSource] = useState("JAMB brochure (placeholder — confirm before launch)");

  const addInst = useAction(async () => {
    await api.admin.createInstitution({ name: instName.trim() });
    setInstName("");
    await institutions.reload();
  });
  const addCourse = useAction(async () => {
    await api.admin.createCourse({ name: courseName.trim() });
    setCourseName("");
    await courses.reload();
  });
  const save = useAction(async () => {
    await api.admin.saveCutoff({ institutionId, courseId, exam, year: Number(year), minScore: Number(minScore), source });
    await cutoffs.reload();
  });

  return (
    <div className="stack">
      <p className="muted">Published minimums only. The student app always says competitive courses may need more.</p>
      <Card title="Add institution">
        <Field label="Name" value={instName} onChange={(e) => setInstName(e.currentTarget.value)} />
        {addInst.error ? <Banner kind="error" text={addInst.error} /> : null}
        <Button onClick={() => void addInst.run()} busy={addInst.busy} disabled={instName.trim().length < 2}>
          Save institution
        </Button>
      </Card>
      <Card title="Add course">
        <Field label="Name" value={courseName} onChange={(e) => setCourseName(e.currentTarget.value)} />
        {addCourse.error ? <Banner kind="error" text={addCourse.error} /> : null}
        <Button onClick={() => void addCourse.run()} busy={addCourse.busy} disabled={courseName.trim().length < 2}>
          Save course
        </Button>
      </Card>
      <Card title="Publish a cut-off">
        <Load state={institutions}>
          {(list) => {
            const rows: Doc[] = Array.isArray(list) ? list : [];
            return (
              <Select label="Institution" value={institutionId} onChange={(e) => setInstitutionId(e.currentTarget.value)}>
                <option value="">Choose…</option>
                {rows.map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.name}
                  </option>
                ))}
              </Select>
            );
          }}
        </Load>
        <Load state={courses}>
          {(list) => {
            const rows: Doc[] = Array.isArray(list) ? list : [];
            return (
              <Select label="Course" value={courseId} onChange={(e) => setCourseId(e.currentTarget.value)}>
                <option value="">Choose…</option>
                {rows.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            );
          }}
        </Load>
        <Select label="Exam" value={exam} onChange={(e) => setExam(e.currentTarget.value)}>
          <option value="UTME">UTME</option>
          <option value="WASSCE">WASSCE</option>
        </Select>
        <Field label="Year" value={year} onChange={(e) => setYear(e.currentTarget.value)} />
        <Field label="Minimum score" value={minScore} onChange={(e) => setMinScore(e.currentTarget.value)} />
        <Field label="Source" value={source} onChange={(e) => setSource(e.currentTarget.value)} />
        {save.error ? <Banner kind="error" text={save.error} /> : null}
        <Button onClick={() => void save.run()} busy={save.busy} disabled={!institutionId || !courseId || source.length < 3}>
          Publish
        </Button>
      </Card>
      <Load state={cutoffs}>
        {(rows) => {
          const list: Doc[] = Array.isArray(rows) ? rows : [];
          return (
            <Card title="Published cut-offs">
              {list.length === 0 ? <p className="muted">None yet.</p> : <Table headers={["Institution", "Course", "Exam", "Year", "Min"]} rows={list.map((c) => [c.institution, c.course, c.exam, c.year, c.minScore])} />}
            </Card>
          );
        }}
      </Load>
    </div>
  );
}
