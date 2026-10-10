"use client";

import { useState } from "react";
import { api } from "../../../lib/api";
import { useAction } from "../../../lib/hooks";
import { Banner, Button, Card, Chip, Field } from "../../../ui/ui";

const FORMATS = ["readefined_a", "readefined_b", "csv"] as const;

export default function ImportWizard() {
  const [format, setFormat] = useState<(typeof FORMATS)[number]>("csv");
  const [text, setText] = useState("");
  const [preview, setPreview] = useState<{ id?: string; errors?: unknown; counts?: unknown; rows?: unknown } | null>(null);
  const run = useAction(async () => {
    const r = await api.admin.previewImport({ format, content: text, defaultExams: ["UTME"] });
    setPreview(r as typeof preview);
  });
  const commit = useAction(async () => {
    if (!preview?.id) return;
    await api.admin.commitImport(preview.id);
  });
  const discard = useAction(async () => {
    if (!preview?.id) return;
    await api.admin.discardImport(preview.id);
    setPreview(null);
  });

  return (
    <div className="stack">
      <h2>Import wizard</h2>
      <p className="muted">Upload → preview errors → commit as drafts. Nothing is approved from here.</p>
      <div className="row">
        {FORMATS.map((f) => (
          <Chip key={f} label={f} selected={format === f} onClick={() => setFormat(f)} />
        ))}
      </div>
      <Field label="File contents" multiline value={text} onChange={(e) => setText(e.currentTarget.value)} />
      {run.error ? <Banner kind="error" text={run.error} /> : null}
      <Button onClick={() => void run.run()} busy={run.busy} disabled={!text.trim()}>
        Preview
      </Button>
      {preview ? (
        <Card title="Preview">
          <pre className="small">{JSON.stringify(preview, null, 2)}</pre>
          <div className="row">
            <Button onClick={() => void commit.run()} busy={commit.busy}>
              Commit drafts
            </Button>
            <Button kind="ghost" onClick={() => void discard.run()} busy={discard.busy}>
              Discard
            </Button>
          </div>
          {commit.error ? <Banner kind="error" text={commit.error} /> : null}
        </Card>
      ) : null}
    </div>
  );
}
