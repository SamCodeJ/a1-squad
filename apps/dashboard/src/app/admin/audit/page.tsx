"use client";

import { useState } from "react";
import { Doc } from "@a1/client";
import { api } from "../../../lib/api";
import { useAsync } from "../../../lib/hooks";
import { Card, Field, Load, Table } from "../../../ui/ui";

export default function Audit() {
  const [permission, setPermission] = useState("");
  const [targetType, setTargetType] = useState("");
  const [applied, setApplied] = useState({ permission: "", targetType: "" });
  const log = useAsync(() => api.admin.auditLog({ limit: 80, permission: applied.permission || undefined, targetType: applied.targetType || undefined }), [applied]);

  return (
    <div className="stack">
      <Card title="Filter">
        <p className="muted">Append-only. Secrets are stripped before they are stored.</p>
        <Field label="Permission (exact)" value={permission} onChange={(e) => setPermission(e.currentTarget.value)} />
        <Field label="Target type" value={targetType} onChange={(e) => setTargetType(e.currentTarget.value)} help="user, payment, school, question, …" />
        <button type="button" className="btn btn-secondary" onClick={() => setApplied({ permission: permission.trim(), targetType: targetType.trim() })}>
          Apply
        </button>
      </Card>
      <Load state={log}>
        {(rows) => {
          const list: Doc[] = Array.isArray(rows) ? rows : [];
          return (
            <Card title="Recent entries">
              {list.length === 0 ? (
                <p className="muted">Nothing matches.</p>
              ) : (
                <Table
                  headers={["When", "Role", "Permission", "Target", "After"]}
                  rows={list.map((e) => [
                    String(e.at).replace("T", " ").slice(0, 19),
                    e.actorRole,
                    e.permission,
                    `${e.targetType} ${String(e.targetId).slice(0, 8)}`,
                    JSON.stringify(e.after ?? {}),
                  ])}
                />
              )}
            </Card>
          );
        }}
      </Load>
    </div>
  );
}
