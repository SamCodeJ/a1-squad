"use client";

import { useState } from "react";
import { Doc } from "@a1/client";
import { api } from "../../../lib/api";
import { useAction, useAsync } from "../../../lib/hooks";
import { Banner, Button, Card, Chip, Field, Load } from "../../../ui/ui";

export default function Seats() {
  const seats = useAsync(() => api.school.seats(), []);
  const [ids, setIds] = useState("");
  const [guardian, setGuardian] = useState(false);
  const assign = useAction(async () => {
    await api.school.assignSeats({ studentIds: ids.split(/[\s,]+/).filter(Boolean), guardianConsentOnFile: guardian });
    await seats.reload();
  });

  return (
    <div className="stack">
      <Card title="Assign seats">
        <p className="muted">Paste student ids. Tick the box only if the school holds signed guardian consent for those children.</p>
        <Field label="Student ids" multiline value={ids} onChange={(e) => setIds(e.currentTarget.value)} />
        <Chip label="We hold the guardians' signed consent" selected={guardian} onClick={() => setGuardian(!guardian)} />
        {assign.error ? <Banner kind="error" text={assign.error} /> : null}
        <Button onClick={() => void assign.run()} busy={assign.busy}>
          Assign
        </Button>
      </Card>
      <Load state={seats}>
        {(s) => (
          <Card title="Current seats">
            <pre className="small">{JSON.stringify(s, null, 2)}</pre>
            {((s as { seats?: Doc[] }).seats ?? []).map((row: Doc) => (
              <Button key={row.studentId} kind="ghost" onClick={() => void api.school.releaseSeat(row.studentId).then(() => seats.reload())}>
                Release {row.nickname ?? row.studentId}
              </Button>
            ))}
          </Card>
        )}
      </Load>
    </div>
  );
}
