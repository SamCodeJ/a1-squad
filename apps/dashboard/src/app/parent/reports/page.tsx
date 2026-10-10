"use client";

import { Doc } from "@a1/client";
import { api } from "../../../lib/api";
import { useAsync } from "../../../lib/hooks";
import { Card, Load } from "../../../ui/ui";

export default function Reports() {
  const list = useAsync(() => api.parent.reports(), []);
  return (
    <div className="stack">
      <Load state={list}>
        {(rows) => {
          const items = Array.isArray(rows) ? rows : (rows as { reports?: Doc[] }).reports ?? [];
          if (items.length === 0) return <p className="muted">No weekly reports yet. They go out on Sunday evening (Lagos) when a child has agreed and a pass includes them.</p>;
          return items.map((r: Doc) => (
            <Card key={r.id} title={r.week ?? r.dueWeek ?? "Weekly report"}>
              <pre className="small">{JSON.stringify(r, null, 2)}</pre>
            </Card>
          ));
        }}
      </Load>
    </div>
  );
}
