"use client";

import { Doc } from "@a1/client";
import { api } from "../../../lib/api";
import { useAsync } from "../../../lib/hooks";
import { Button, Card, Load } from "../../../ui/ui";

export default function QuestionReports() {
  const list = useAsync(() => api.admin.questionReports(), []);
  return (
    <Load state={list}>
      {(body) => {
        const rows: Doc[] = Array.isArray(body) ? body : (body as { items?: Doc[] }).items ?? [];
        if (rows.length === 0) return <p className="muted">No open reports.</p>;
        return rows.map((r) => (
          <Card key={r.id} title={r.category ?? "Report"}>
            <p>{r.detail}</p>
            <div className="row">
              <Button onClick={() => void api.admin.updateQuestionReport(r.id, { status: "fixed" }).then(() => list.reload())}>Fixed</Button>
              <Button kind="ghost" onClick={() => void api.admin.updateQuestionReport(r.id, { status: "dismissed" }).then(() => list.reload())}>
                Dismiss
              </Button>
            </div>
          </Card>
        ));
      }}
    </Load>
  );
}
