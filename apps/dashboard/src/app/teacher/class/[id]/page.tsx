"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { Doc } from "@a1/client";
import { api } from "../../../../lib/api";
import { useAction, useAsync } from "../../../../lib/hooks";
import { Banner, Button, Card, Field, Load } from "../../../../ui/ui";

export default function ClassDetail() {
  const { id } = useParams<{ id: string }>();
  const overview = useAsync(() => api.classes.overview(id), [id]);
  const assignments = useAsync(() => api.classes.assignments(id), [id]);
  const sittings = useAsync(() => api.classes.sittings(id), [id]);
  const [invite, setInvite] = useState<string | null>(null);
  const [title, setTitle] = useState("Practice set");
  const [subject, setSubject] = useState("mathematics");
  const [due, setDue] = useState("");

  const code = useAction(async () => {
    const r = await api.classes.invite(id);
    setInvite((r as { code?: string }).code ?? JSON.stringify(r));
  });
  const assign = useAction(async () => {
    await api.classes.createAssignment(id, { title, kind: "drill", subject, count: 10, dueAt: due || new Date(Date.now() + 7 * 86400000).toISOString() });
    await assignments.reload();
  });
  const sitting = useAction(async () => {
    const r = await api.classes.createSitting(id, { kind: "diagnostic", windowMinutes: 60 });
    await sittings.reload();
    return r;
  });

  return (
    <div className="stack">
      <Load state={overview}>
        {(o) => (
          <Card title="Overview">
            <p>
              Shared students: {o.sharedCount ?? o.shared ?? "—"}. Not shared (names hidden): {o.hiddenCount ?? o.notShared ?? "—"}.
            </p>
            <p>
              Ready: {o.readiness?.ready ?? o.ready ?? "—"}. Ready with work: {o.readiness?.readyWithWork ?? o.readyWithWork ?? "—"}. High
              risk: {o.readiness?.highRisk ?? o.highRisk ?? "—"}.
            </p>
            <p className="muted">
              Weakest topics:{" "}
              {(o.weakTopics ?? [])
                .slice(0, 5)
                .map((t: { name?: string; topic?: string }) => t.name ?? t.topic)
                .filter(Boolean)
                .join(", ") || "not enough shared first attempts yet"}
              .
            </p>
            <p className="muted">Inactive (7 days): {(o.inactive ?? []).length || 0} students who share results.</p>
          </Card>
        )}
      </Load>
      <Card title="Join code">
        <Button kind="secondary" onClick={() => void code.run()} busy={code.busy}>
          New join code
        </Button>
        {invite ? <p>Students enter this code in the app: <strong>{invite}</strong></p> : null}
      </Card>
      <Card title="Assign a drill">
        <Field label="Title" value={title} onChange={(e) => setTitle(e.currentTarget.value)} />
        <Field label="Subject code" value={subject} onChange={(e) => setSubject(e.currentTarget.value)} />
        <Field label="Due (YYYY-MM-DD)" value={due} onChange={(e) => setDue(e.currentTarget.value)} />
        {assign.error ? <Banner kind="error" text={assign.error} /> : null}
        <Button onClick={() => void assign.run()} busy={assign.busy}>
          Assign
        </Button>
      </Card>
      <Card title="Supervised sitting">
        <p className="muted">Opens a diagnostic with a start code. Students join from Class work in the app. It does not use their free monthly mock.</p>
        {sitting.error ? <Banner kind="error" text={sitting.error} /> : null}
        <Button kind="secondary" onClick={() => void sitting.run()} busy={sitting.busy}>
          Open a sitting
        </Button>
      </Card>
      <Load state={assignments}>
        {(list) => {
          const rows = Array.isArray(list) ? list : (list as { assignments?: Doc[] }).assignments ?? [];
          return rows.map((a: Doc) => (
            <Card key={a.id} title={a.title}>
              <p className="muted">Due {String(a.dueAt ?? a.due_at ?? "")}</p>
            </Card>
          ));
        }}
      </Load>
      <Load state={sittings}>
        {(list) => {
          const rows = Array.isArray(list) ? list : (list as { sittings?: Doc[] }).sittings ?? [];
          return rows.map((s: Doc) => (
            <Card key={s.id} title="Sitting">
              <p>Start code: {s.code ?? s.startCode}</p>
              <Button kind="ghost" onClick={() => void api.classes.closeSitting(id, s.id)}>
                Close early
              </Button>
            </Card>
          ));
        }}
      </Load>
      <p>
        <Link href="/teacher">All classes</Link>
      </p>
    </div>
  );
}
