"use client";

import Link from "next/link";
import { useState } from "react";
import { Doc } from "@a1/client";
import { api } from "../../lib/api";
import { useAction, useAsync } from "../../lib/hooks";
import { Banner, Button, Card, Field, Load } from "../../ui/ui";

export default function ParentHome() {
  const kids = useAsync(() => api.parent.children(), []);
  const [code, setCode] = useState("");
  const link = useAction(async () => {
    await api.parent.link({ code: code.trim() });
    setCode("");
    await kids.reload();
  });

  return (
    <div className="stack">
      <Card title="Link a child">
        <p className="muted">Ask your child for the invite code from Me → Ask a parent, or confirm the SMS we sent.</p>
        <Field label="Invite code" value={code} onChange={(e) => setCode(e.currentTarget.value)} />
        {link.error ? <Banner kind="error" text={link.error} /> : null}
        <Button onClick={() => void link.run()} busy={link.busy} disabled={code.trim().length < 6}>
          Link
        </Button>
      </Card>
      <Load state={kids}>
        {(list) => {
          const rows = Array.isArray(list) ? list : (list as { children?: Doc[] }).children ?? [];
          if (rows.length === 0) return <p className="muted">No children linked yet.</p>;
          return rows.map((c: Doc) => (
            <Card key={c.id ?? c.studentId}>
              <h2>{c.nickname ?? c.name}</h2>
              <Link href={`/parent/child/${c.id ?? c.studentId}`}>See this week</Link>
            </Card>
          ));
        }}
      </Load>
    </div>
  );
}
