"use client";

import { useState } from "react";
import { Doc } from "@a1/client";
import { api } from "../../../lib/api";
import { useAction, useAsync } from "../../../lib/hooks";
import { Banner, Button, Card, Field, Load, Table } from "../../../ui/ui";

export default function Support() {
  const [q, setQ] = useState("");
  const [needle, setNeedle] = useState("");
  const users = useAsync(() => (needle.length >= 2 ? api.admin.users(needle) : Promise.resolve([])), [needle]);
  const requests = useAsync(() => api.admin.dataRequests(), []);
  const [reason, setReason] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  const [grantId, setGrantId] = useState("");
  const [grantReason, setGrantReason] = useState("");

  const revoke = useAction(async () => {
    if (!picked) return;
    await api.admin.revokeSessions(picked, { reason });
    setReason("");
  });
  const grant = useAction(async () => {
    await api.admin.grantPass({ studentId: grantId.trim() || picked, plan: "weekly", exam: "UTME", reason: grantReason.trim() });
    setGrantReason("");
  });

  return (
    <div className="stack">
      <Card title="Find a person">
        <p className="muted">Search by nickname, email or phone. Contacts are masked.</p>
        <Field label="Search" value={q} onChange={(e) => setQ(e.currentTarget.value)} />
        <Button kind="secondary" onClick={() => setNeedle(q.trim())} disabled={q.trim().length < 2}>
          Search
        </Button>
        <Load state={users}>
          {(list) => {
            const rows: Doc[] = Array.isArray(list) ? list : [];
            if (rows.length === 0) return needle ? <p className="muted">No matches.</p> : null;
            return (
              <Table
                headers={["Nickname", "Status", "Contact", "Roles", ""]}
                rows={rows.map((u) => [
                  u.nickname,
                  u.status,
                  u.phone ?? u.email ?? "—",
                  (u.roles ?? []).map((r: Doc) => r.role).join(", "),
                  <Button key={u.id} kind="ghost" onClick={() => { setPicked(u.id); setGrantId(u.id); }}>
                    Use
                  </Button>,
                ])}
              />
            );
          }}
        </Load>
      </Card>
      <Card title="Sign out everywhere">
        <p className="muted">Closes refresh tokens. The current access token expires on its own (15 minutes in production).</p>
        <Field label="User id" value={picked ?? ""} onChange={(e) => setPicked(e.currentTarget.value)} />
        <Field label="Reason" value={reason} onChange={(e) => setReason(e.currentTarget.value)} />
        {revoke.error ? <Banner kind="error" text={revoke.error} /> : null}
        <Button kind="danger" onClick={() => void revoke.run()} busy={revoke.busy} disabled={!picked || reason.length < 3}>
          Revoke sessions
        </Button>
      </Card>
      <Card title="Grant a weekly pass">
        <Field label="Student id" value={grantId} onChange={(e) => setGrantId(e.currentTarget.value)} />
        <Field label="Reason" value={grantReason} onChange={(e) => setGrantReason(e.currentTarget.value)} />
        {grant.error ? <Banner kind="error" text={grant.error} /> : null}
        <Button onClick={() => void grant.run()} busy={grant.busy} disabled={grantId.length < 8 || grantReason.length < 3}>
          Grant
        </Button>
      </Card>
      <Load state={requests}>
        {(body) => {
          const rows: Doc[] = (body as { requests?: Doc[] }).requests ?? [];
          return (
            <Card title="Data export and deletion requests">
              {rows.length === 0 ? (
                <p className="muted">None open.</p>
              ) : (
                <Table
                  headers={["Kind", "Status", "Due", "Overdue"]}
                  rows={rows.map((r) => [r.kind, r.status, String(r.dueBy).slice(0, 10), r.overdue ? "yes" : "no"])}
                />
              )}
            </Card>
          );
        }}
      </Load>
    </div>
  );
}
