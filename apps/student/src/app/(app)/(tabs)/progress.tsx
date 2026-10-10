import { useRouter } from "expo-router";
import { Doc } from "@a1/client";
import { api } from "../../../lib/api";
import { useExams } from "../../../lib/exams";
import { useAsync } from "../../../lib/hooks";
import { Button, Card, ExamSwitch, Load, Loading, ReadinessBadge, Row, Screen, Section, T } from "../../../ui";

const KIND: Record<string, string> = { diagnostic: "Diagnostic", full_mock: "Full mock", drill: "Practice" };

export default function Progress() {
  const router = useRouter();
  const { current } = useExams();
  const exam = current?.exam;
  const readiness = useAsync(() => (exam ? api.reports.readiness(exam) : Promise.resolve(null)), [exam]);
  const history = useAsync(() => api.sessions.history(), []);

  if (!exam) return <Loading />;
  return (
    <Screen
      onRefresh={async () => {
        await Promise.all([readiness.reload(), history.reload()]);
      }}
      refreshing={readiness.loading}
    >
      <T variant="headline">Progress</T>
      <ExamSwitch />

      <Section title="How ready are you?">
        <Load state={readiness}>
          {(r) =>
            !r ? null : r.locked ? (
              <Card>
                <T tone="secondary">{r.message}</T>
                <Button label="Unlock the readiness check" kind="secondary" small onPress={() => router.push("/(app)/plans")} />
              </Card>
            ) : (
              <Card onPress={() => router.push("/(app)/readiness")} label="Readiness details">
                <ReadinessBadge level={r.readiness.level} />
                {(r.readiness.reasons ?? []).slice(0, 2).map((x: string) => (
                  <T key={x} tone="secondary">
                    {x}
                  </T>
                ))}
                <T variant="small" tone="link">See details</T>
              </Card>
            )
          }
        </Load>
        <Row wrap>
          <Button label="Predicted score" small onPress={() => router.push("/(app)/prediction")} />
          <Button label="My target" small kind="secondary" onPress={() => router.push("/(app)/target")} />
          <Button label="Send my real result" small kind="secondary" onPress={() => router.push("/(app)/real-result")} />
        </Row>
      </Section>

      <Section title="Rewards">
        <Row wrap>
          <Button label="XP and badges" small kind="secondary" onPress={() => router.push("/(app)/rewards")} />
          <Button label="Weak topics" small kind="secondary" onPress={() => router.push("/(app)/mistakes")} />
        </Row>
      </Section>

      <Section title="Past tests">
        <Load state={history}>
          {(rows) =>
            rows.length === 0 ? (
              <Card>
                <T tone="secondary">Nothing yet. Your tests will show here.</T>
              </Card>
            ) : (
              rows.slice(0, 30).map((s: Doc) => (
                <Card key={s.id} onPress={() => router.push({ pathname: s.status === "in_progress" ? "/(app)/test/[id]" : "/(app)/result/[id]", params: { id: s.id } })} label={`${KIND[s.kind] ?? s.kind}`}>
                  <Row style={{ justifyContent: "space-between" }}>
                    <T bold>{KIND[s.kind] ?? s.kind}</T>
                    <T tone="secondary">{s.status === "in_progress" ? "In progress" : s.overallPercent != null ? `${Math.round(s.overallPercent)}%` : ""}</T>
                  </Row>
                  <T variant="small" tone="secondary">
                    {String(s.startedAt ?? "").slice(0, 10)} · {String(s.exam ?? "").replace("_", "-")}
                    {s.kind === "full_mock" && s.totalMax ? ` · ${s.totalPoints}/${s.totalMax}` : ""}
                  </T>
                </Card>
              ))
            )
          }
        </Load>
      </Section>
    </Screen>
  );
}
