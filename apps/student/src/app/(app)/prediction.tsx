import { useRouter } from "expo-router";
import { Doc } from "@a1/client";
import { api } from "../../lib/api";
import { useExams } from "../../lib/exams";
import { useAsync } from "../../lib/hooks";
import { Banner, Button, Card, ExamSwitch, Load, Loading, Pill, ReadinessBadge, Row, Screen, T, Title } from "../../ui";

/** The predicted range. It is always shown as a range, labelled beta, with how it was worked out. */
export default function Prediction() {
  const router = useRouter();
  const { current } = useExams();
  const exam = current?.exam;
  const state = useAsync(() => (exam ? api.reports.prediction(exam) : Promise.resolve(null)), [exam]);
  if (!exam) return <Loading />;

  return (
    <Screen onRefresh={state.reload}>
      <Title text="Predicted score" />
      <ExamSwitch />
      <Load state={state}>
        {(r) => {
          if (!r) return null;
          if (r.locked) {
            return (
              <Card>
                <T bold>Your predicted score is part of the paid plans</T>
                <T tone="secondary">{r.message}</T>
                {r.target?.score ? <T tone="secondary">Your target: {r.target.score}</T> : null}
                <Button label="See passes" onPress={() => router.push("/(app)/plans")} />
              </Card>
            );
          }
          const p: Doc = r.prediction;
          return (
            <>
              <Pill text="Beta" icon="β" />
              {p.status !== "ok" ? (
                <Card>
                  <T bold>No prediction yet</T>
                  <T tone="secondary">{p.message}</T>
                  <Button label="Take a full mock" onPress={() => router.push("/(app)/test/new")} />
                </Card>
              ) : p.kind === "utme_scaled" ? (
                <Card>
                  <T variant="small" tone="secondary">Your likely score range</T>
                  <T variant="display">{p.low} to {p.high}</T>
                  <T tone="secondary">Out of {p.max}. Most likely around {p.mid}.</T>
                  <T variant="small" tone="secondary">Based on {p.basedOnMocks} test{p.basedOnMocks === 1 ? "" : "s"}{p.basis === "diagnostic" ? " (a short diagnostic, so the range is wide)" : ""}.</T>
                </Card>
              ) : (
                <>
                  <Card>
                    <T variant="small" tone="secondary">Likely grades</T>
                    {p.subjects.map((s: Doc) => (
                      <Row key={s.code} style={{ justifyContent: "space-between" }}>
                        <T bold>{String(s.code).replace(/_/g, " ")}</T>
                        <T bold>{s.lowGrade === s.highGrade ? s.lowGrade : `${s.lowGrade} to ${s.highGrade}`}</T>
                      </Row>
                    ))}
                    <T tone="secondary">Credits: {p.credits.min} to {p.credits.max}. You need five including English and Mathematics.</T>
                  </Card>
                </>
              )}
              {p.note ? <Banner text={p.note} /> : null}
              {r.gap?.kind === "utme_scaled" ? (
                <Card>
                  <T bold>Gap to your target of {r.gap.target}</T>
                  <T tone="secondary">
                    {r.gap.position === "on_track" ? "Your whole range is above your target. Keep it up." : r.gap.position === "within_reach" ? `About ${Math.round(r.gap.gapToMid)} marks to go. Within reach.` : `About ${Math.round(r.gap.gapToMid)} marks to go. Focus on your weak topics.`}
                  </T>
                </Card>
              ) : r.gap?.kind === "no_target" ? (
                <Button label="Set a target score" kind="secondary" onPress={() => router.push("/(app)/target")} />
              ) : null}
              {r.readiness ? (
                <Card onPress={() => router.push("/(app)/readiness")} label="Readiness">
                  <ReadinessBadge level={r.readiness.level} />
                  {r.readinessMessage ? <T tone="secondary">{r.readinessMessage}</T> : null}
                </Card>
              ) : r.readinessLocked ? (
                <Card>
                  <T tone="secondary">The Ready / Ready with work / High risk check is on the Season Pass.</T>
                  <Button label="See passes" kind="secondary" small onPress={() => router.push("/(app)/plans")} />
                </Card>
              ) : null}
              <T variant="small" tone="secondary">This is an estimate from your own practice. It is not a promise of your real score.</T>
            </>
          );
        }}
      </Load>
    </Screen>
  );
}
