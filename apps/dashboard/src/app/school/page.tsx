"use client";

import { api } from "../../lib/api";
import { useAsync } from "../../lib/hooks";
import { Card, Load } from "../../ui/ui";

export default function SchoolHome() {
  const overview = useAsync(() => api.school.overview(), []);
  return (
    <Load state={overview}>
      {(o) => (
        <div className="stack">
          <Card title="Classes and seats">
            <p>Seats used: {o.seats?.used ?? "—"} of {o.seats?.purchased ?? "—"}</p>
            <p className="muted">At-risk students and class lists only include students who share results with this school.</p>
          </Card>
          <Card title="Detail">
            <pre className="small">{JSON.stringify(o, null, 2)}</pre>
          </Card>
        </div>
      )}
    </Load>
  );
}
