"use client";

import { useState } from "react";
import { Doc } from "@a1/client";
import { api } from "../../../lib/api";
import { useAction, useAsync } from "../../../lib/hooks";
import { Banner, Button, Card, Field, Load } from "../../../ui/ui";

export default function Exams() {
  const editions = useAsync(() => api.admin.editions(), []);
  const [item, setItem] = useState("");
  const [evidence, setEvidence] = useState("");
  const [date, setDate] = useState("");
  const act = useAction(async (id: string, status: "draft" | "confirmed" | "live") => {
    await api.admin.setEditionStatus(id, { status });
    await editions.reload();
  });
  const resolve = useAction(async (id: string) => {
    await api.admin.resolveConfirm(id, { item, evidence });
    await editions.reload();
  });

  return (
    <Load state={editions}>
      {(list) => {
        const rows = Array.isArray(list) ? list : (list as { editions?: Doc[] }).editions ?? [];
        return (
          <div className="stack">
            {rows.map((e: Doc) => (
              <Card key={e.id} title={`${e.exam ?? e.code} ${e.year ?? ""}`}>
                <p>Status: {e.status} {e.active ? "(active)" : ""}</p>
                <p className="muted">CONFIRM items must be resolved with evidence before going live.</p>
                <pre className="small">{JSON.stringify(e.confirm ?? e.config?.confirm ?? [], null, 2)}</pre>
                <Field label="CONFIRM item" value={item} onChange={(ev) => setItem(ev.currentTarget.value)} />
                <Field label="Evidence" value={evidence} onChange={(ev) => setEvidence(ev.currentTarget.value)} />
                <div className="row">
                  <Button kind="secondary" onClick={() => void resolve.run(e.id)} busy={resolve.busy}>
                    Resolve item
                  </Button>
                  <Button onClick={() => void act.run(e.id, "confirmed")} busy={act.busy}>
                    Mark confirmed
                  </Button>
                  <Button onClick={() => void act.run(e.id, "live")} busy={act.busy}>
                    Go live
                  </Button>
                </div>
                <Field label="Exam date (YYYY-MM-DD)" value={date} onChange={(ev) => setDate(ev.currentTarget.value)} />
                <Button kind="ghost" onClick={() => void api.admin.setExamDate({ exam: e.exam ?? e.code, date: date || null })}>
                  Save exam date
                </Button>
              </Card>
            ))}
            {act.error || resolve.error ? <Banner kind="error" text={act.error ?? resolve.error ?? ""} /> : null}
          </div>
        );
      }}
    </Load>
  );
}
