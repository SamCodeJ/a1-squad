"use client";

import { Doc } from "@a1/client";
import { api } from "../../../lib/api";
import { useAsync } from "../../../lib/hooks";
import { Button, Card, Load } from "../../../ui/ui";

export default function RealResults() {
  const queue = useAsync(() => api.admin.realResults(), []);
  return (
    <Load state={queue}>
      {(body) => {
        const rows: Doc[] = Array.isArray(body) ? body : (body as { items?: Doc[] }).items ?? [];
        if (rows.length === 0) return <p className="muted">No submissions waiting.</p>;
        return (
          <div className="stack">
            {rows.map((r) => (
              <Card key={r.id} title={r.nickname ?? r.id}>
                <p className="muted">
                  {r.exam} {r.year} · {r.status}
                </p>
                <div className="row">
                  <Button onClick={() => void api.admin.decideRealResult(r.id, { decision: "verify" }).then(() => queue.reload())}>Verify</Button>
                  <Button kind="danger" onClick={() => void api.admin.decideRealResult(r.id, { decision: "reject" }).then(() => queue.reload())}>
                    Reject
                  </Button>
                </div>
              </Card>
            ))}
          </div>
        );
      }}
    </Load>
  );
}
