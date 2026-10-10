"use client";

import { Doc } from "@a1/client";
import { api } from "../../../lib/api";
import { useAuth } from "../../../lib/auth";
import { useAsync } from "../../../lib/hooks";
import { Button, Card, Load } from "../../../ui/ui";

export default function Teachers() {
  const { schoolId } = useAuth();
  const id = schoolId();
  const pending = useAsync(() => (id ? api.school.pendingTeachers(id) : Promise.resolve([])), [id]);
  if (!id) return <p>Your account is not tied to a school.</p>;
  return (
    <Load state={pending}>
      {(list) => {
        const rows = Array.isArray(list) ? list : (list as { teachers?: Doc[] }).teachers ?? [];
        if (rows.length === 0) return <p className="muted">No teachers waiting for approval.</p>;
        return rows.map((t: Doc) => (
          <Card key={t.userId ?? t.id} title={t.nickname ?? t.realName ?? "Teacher"}>
            <div className="row">
              <Button onClick={() => void api.school.decideTeacher(id, t.userId ?? t.id, true).then(() => pending.reload())}>Approve</Button>
              <Button kind="danger" onClick={() => void api.school.decideTeacher(id, t.userId ?? t.id, false).then(() => pending.reload())}>
                Reject
              </Button>
            </div>
          </Card>
        ));
      }}
    </Load>
  );
}
