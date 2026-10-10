"use client";

import Link from "next/link";
import { useState } from "react";
import { Doc } from "@a1/client";
import { api } from "../../../lib/api";
import { useAsync } from "../../../lib/hooks";
import { Chip, Load } from "../../../ui/ui";
import { MathPreview } from "../../../ui/MathPreview";

const STATUSES = ["draft", "in_review", "approved", "retired"] as const;

export default function Questions() {
  const [status, setStatus] = useState<(typeof STATUSES)[number]>("in_review");
  const list = useAsync(() => api.admin.questions({ status, limit: 50 }), [status]);
  return (
    <div className="stack">
      <div className="row">
        {STATUSES.map((s) => (
          <Chip key={s} label={s.replace("_", " ")} selected={status === s} onClick={() => setStatus(s)} />
        ))}
        <Link href="/admin/questions/new">New question</Link>
      </div>
      <Load state={list}>
        {(body) => {
          const rows: Doc[] = Array.isArray(body) ? body : (body as { items?: Doc[]; questions?: Doc[] }).items ?? (body as { questions?: Doc[] }).questions ?? [];
          if (rows.length === 0) return <p className="muted">Nothing in this queue.</p>;
          return rows.map((q) => (
            <article key={q.id} className="card">
              <p className="muted small">
                {q.subject} · {q.status} · {q.id}
              </p>
              <MathPreview text={q.stem ?? ""} />
              <Link href={`/admin/questions/${q.id}`}>Open</Link>
            </article>
          ));
        }}
      </Load>
    </div>
  );
}
