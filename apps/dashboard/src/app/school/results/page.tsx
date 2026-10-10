"use client";

import { useState } from "react";
import { api } from "../../../lib/api";
import { useAction } from "../../../lib/hooks";
import { Banner, Button, Card, Field } from "../../../ui/ui";

export default function Results() {
  const [csv, setCsv] = useState("phone_or_email,exam,year,subject,result\n");
  const [out, setOut] = useState<string | null>(null);
  const upload = useAction(async () => {
    const r = await api.school.uploadResults({ csv });
    setOut(JSON.stringify(r, null, 2));
  });
  const pdf = useAction(async () => {
    const f = await api.school.termReportPdf();
    const blob = new Blob([f.bytes], { type: f.contentType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "a1-squad-term-report.pdf";
    a.click();
    URL.revokeObjectURL(url);
  });

  return (
    <div className="stack">
      <Card title="Upload real results">
        <p className="muted">CSV of phone or email, exam, year, subject, result. Only students who share with this school are updated. Unknown and unshared look the same, so accounts cannot be probed.</p>
        <Field label="CSV" multiline value={csv} onChange={(e) => setCsv(e.currentTarget.value)} />
        {upload.error ? <Banner kind="error" text={upload.error} /> : null}
        <Button onClick={() => void upload.run()} busy={upload.busy}>
          Upload
        </Button>
        {out ? <pre className="small">{out}</pre> : null}
      </Card>
      <Card title="Term report">
        <Button kind="secondary" onClick={() => void pdf.run()} busy={pdf.busy}>
          Download PDF
        </Button>
      </Card>
    </div>
  );
}
