"use client";

import { useParams } from "next/navigation";
import { ExamCode } from "@a1/client";
import { api } from "../../../../lib/api";
import { useAction, useAsync } from "../../../../lib/hooks";
import { QuestionForm } from "../../../../ui/QuestionForm";
import { Banner, Button, Card, Field, Load } from "../../../../ui/ui";
import { MathPreview } from "../../../../ui/MathPreview";
import { useState } from "react";

export default function QuestionDetail() {
  const { id } = useParams<{ id: string }>();
  const q = useAsync(() => api.admin.question(id), [id]);
  const drafts = useAsync(() => api.admin.aiDrafts(id), [id]);
  const [note, setNote] = useState("");
  const act = useAction(async (what: "submit" | "approve" | "sendBack" | "retire" | "ai") => {
    if (what === "submit") await api.admin.submitQuestion(id);
    if (what === "approve") await api.admin.approve(id);
    if (what === "sendBack") await api.admin.sendBack(id, { note });
    if (what === "retire") await api.admin.retire(id, { note });
    if (what === "ai") await api.admin.aiDraft(id);
    await Promise.all([q.reload(), drafts.reload()]);
  });

  return (
    <Load state={q}>
      {(data) => {
        const stem = data.stem ?? data.current?.stem ?? "";
        return (
          <div className="stack">
            <Card title="Current wording">
              <p className="muted">
                {data.status} · {data.subject}
              </p>
              <MathPreview text={stem} />
            </Card>
            <div className="row">
              <Button onClick={() => void act.run("submit")} busy={act.busy}>
                Send to review
              </Button>
              <Button onClick={() => void act.run("approve")} busy={act.busy}>
                Approve
              </Button>
              <Button kind="secondary" onClick={() => void act.run("ai")} busy={act.busy}>
                Ask AI for a draft solution
              </Button>
            </div>
            <Field label="Note for send-back or retire" value={note} onChange={(e) => setNote(e.currentTarget.value)} />
            <div className="row">
              <Button kind="secondary" onClick={() => void act.run("sendBack")} busy={act.busy} disabled={note.length < 3}>
                Send back
              </Button>
              <Button kind="danger" onClick={() => void act.run("retire")} busy={act.busy} disabled={note.length < 3}>
                Retire
              </Button>
            </div>
            {act.error ? <Banner kind="error" text={act.error} /> : null}
            <QuestionForm
              title="Edit (creates a new version)"
              initial={{
                examCodes: (data.examCodes as ExamCode[] | undefined) ?? ["UTME"],
                subject: data.subject,
                topicId: data.topicId,
                difficulty: data.difficulty,
                stem,
                options: data.options ?? [],
                correctIndex: data.correctIndex ?? 0,
                workedSolution: data.workedSolution,
                optionExplanations: data.optionExplanations,
              }}
              onSave={async (body) => {
                await api.admin.updateQuestion(id, body);
                await q.reload();
              }}
            />
            <Load state={drafts}>
              {(d) => {
                const rows = Array.isArray(d) ? d : (d as { drafts?: { id: string; status?: string; output?: { workedSolution?: string } }[] }).drafts ?? [];
                return (
                  <Card title="AI drafts (never auto-applied)">
                    {rows.length === 0 ? <p className="muted">None yet. A reviewer must accept a draft before it can be copied into the question.</p> : null}
                    {rows.map((x) => (
                      <div key={x.id} className="stack">
                        <p className="muted">{x.status ?? "pending"}</p>
                        <p>{x.output?.workedSolution ?? JSON.stringify(x.output ?? x)}</p>
                        <div className="row">
                          <Button kind="secondary" onClick={() => void api.admin.decideAiDraft(x.id, { decision: "accept" }).then(() => drafts.reload())}>
                            Accept
                          </Button>
                          <Button kind="ghost" onClick={() => void api.admin.decideAiDraft(x.id, { decision: "reject" }).then(() => drafts.reload())}>
                            Reject
                          </Button>
                        </div>
                      </div>
                    ))}
                  </Card>
                );
              }}
            </Load>
          </div>
        );
      }}
    </Load>
  );
}
