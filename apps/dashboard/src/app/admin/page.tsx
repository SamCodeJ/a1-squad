"use client";

import { useState } from "react";
import { ExamCode } from "@a1/client";
import { formatNaira } from "@a1/core/client";
import { api } from "../../lib/api";
import { useAsync } from "../../lib/hooks";
import { Card, Chip, Load, Table } from "../../ui/ui";

const EXAMS: ExamCode[] = ["UTME", "WASSCE"];

function Stat({ label, value }: { label: string; value: string | number | null | undefined }) {
  return (
    <div className="card">
      <p className="muted small">{label}</p>
      <p>
        <strong>{value ?? "—"}</strong>
      </p>
    </div>
  );
}

export default function Kpi() {
  const [exam, setExam] = useState<ExamCode>("UTME");
  const weekly = useAsync(() => api.admin.kpi({ weeks: 8, exam }), [exam]);
  const season = useAsync(() => api.admin.kpiSeason({ exam }), [exam]);

  return (
    <div className="stack">
      <div className="row">
        {EXAMS.map((e) => (
          <Chip key={e} label={e} selected={exam === e} onClick={() => setExam(e)} />
        ))}
      </div>
      <Load state={season}>
        {(s) => {
          const t = s.totals ?? {};
          return (
            <Card title={`This season (${s.startsOn ?? "—"} to ${s.endsOn ?? "—"})`}>
              <div className="row">
                <Stat label="Registered students" value={t.registeredStudents} />
                <Stat label="New this season" value={t.newStudents} />
                <Stat label="Weekly active (latest week in range)" value={t.weeklyActiveStudents} />
                <Stat label="Diagnostics" value={t.diagnosticsCompleted} />
                <Stat label="Free to paid" value={t.freeToPaidPercent != null ? `${t.freeToPaidPercent}%` : "—"} />
                <Stat label="Revenue" value={t.revenueKobo?.total != null ? formatNaira(t.revenueKobo.total) : "—"} />
                <Stat label="Paying schools" value={t.payingSchools} />
                <Stat label="Licence seats used" value={t.licenceSeatsUsedPercent != null ? `${t.licenceSeatsUsedPercent}%` : "—"} />
                <Stat label="New users per existing" value={t.newUsersPerExistingUser} />
                <Stat
                  label="Score improvement"
                  value={
                    t.averageScoreImprovement?.percentagePoints != null
                      ? `${t.averageScoreImprovement.percentagePoints} pts (${t.averageScoreImprovement.students} students)`
                      : "—"
                  }
                />
              </div>
              <p className="muted small">
                Funnel of students who signed up in this season: signed up {t.funnel?.signedUp ?? 0} → diagnostic {t.funnel?.diagnostic ?? 0} →
                paywall {t.funnel?.paywallViewed ?? 0} → purchased {t.funnel?.purchased ?? 0}.
              </p>
            </Card>
          );
        }}
      </Load>
      <Load state={weekly}>
        {(w) => {
          const weeks = w.weeks ?? [];
          return (
            <Card title="By Lagos week (Monday to Sunday)">
              <Table
                headers={["Week from", "New", "Active", "Diagnostics", "Purchases", "Revenue", "Referrals"]}
                rows={weeks.map((k: { from: string; newStudents: number; weeklyActiveStudents: number; diagnosticsCompleted: number; purchases: number; revenueKobo?: { total: number }; referralSignups: number }) => [
                  k.from,
                  k.newStudents,
                  k.weeklyActiveStudents,
                  k.diagnosticsCompleted,
                  k.purchases,
                  k.revenueKobo?.total != null ? formatNaira(k.revenueKobo.total) : "—",
                  k.referralSignups,
                ])}
              />
            </Card>
          );
        }}
      </Load>
    </div>
  );
}
