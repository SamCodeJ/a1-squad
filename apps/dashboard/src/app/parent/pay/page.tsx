"use client";

import { useState } from "react";
import { ExamCode } from "@a1/client";
import { formatNaira } from "@a1/core/client";
import { api } from "../../../lib/api";
import { useAction, useAsync } from "../../../lib/hooks";
import { Banner, Button, Card, Chip, Field, Load } from "../../../ui/ui";

const EXAMS: ExamCode[] = ["UTME", "WASSCE", "NECO", "POST_UTME"];

export default function Pay() {
  const kids = useAsync(() => api.parent.children(), []);
  const [exam, setExam] = useState<ExamCode>("UTME");
  const [studentId, setStudentId] = useState<string>("");
  const [coupon, setCoupon] = useState("");
  const catalog = useAsync(() => api.billing.plans(exam), [exam]);
  const quote = useAction(async (plan: "weekly" | "season") => {
    const q = await api.billing.quote({ plan, exam, studentId: studentId || undefined, coupon: coupon || undefined });
    const c = await api.billing.checkout({ plan, exam, studentId: studentId || undefined, coupon: coupon || undefined });
    window.location.href = c.checkoutUrl;
    return q;
  });

  return (
    <div className="stack">
      <p>Buy a Weekly or Season Pass for a linked child. The sibling discount applies automatically when it should.</p>
      <div className="row">
        {EXAMS.map((e) => (
          <Chip key={e} label={e} selected={exam === e} onClick={() => setExam(e)} />
        ))}
      </div>
      <Load state={kids}>
        {(list) => {
          const rows = Array.isArray(list) ? list : (list as { children?: { id?: string; studentId?: string; nickname?: string }[] }).children ?? [];
          return (
            <div className="row">
              {rows.map((c) => {
                const id = c.id ?? c.studentId ?? "";
                return <Chip key={id} label={c.nickname ?? id} selected={studentId === id} onClick={() => setStudentId(id)} />;
              })}
            </div>
          );
        }}
      </Load>
      <Field label="Coupon (optional)" value={coupon} onChange={(e) => setCoupon(e.currentTarget.value)} />
      <Load state={catalog}>
        {(cat) => (
          <div className="row">
            {cat.passes.map((p) => (
              <Card key={p.plan} title={p.name}>
                <p>{formatNaira(p.priceKobo)}</p>
                <Button onClick={() => void quote.run(p.plan)} busy={quote.busy} disabled={!p.available}>
                  Buy {p.plan}
                </Button>
              </Card>
            ))}
          </div>
        )}
      </Load>
      {quote.error ? <Banner kind="error" text={quote.error} /> : null}
    </div>
  );
}
