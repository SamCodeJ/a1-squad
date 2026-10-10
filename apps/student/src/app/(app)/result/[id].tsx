import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { View } from "react-native";
import { api } from "../../../lib/api";
import { useAsync } from "../../../lib/hooks";
import { takeNewBadges } from "../../../lib/transient";
import { AnswerBadge, Banner, Button, Card, Load, MathText, Pill, ProgressBar, ReportQuestion, Row, Screen, Section, T } from "../../../ui";

const LETTERS = ["A", "B", "C", "D", "E"];

export default function Result() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const sessionId = String(id);
  const router = useRouter();
  const [badges] = useState(() => takeNewBadges(sessionId));
  const state = useAsync(async () => {
    const [full, report] = await Promise.all([api.sessions.result(sessionId), api.reports.result(sessionId)]);
    return { full, report };
  }, [sessionId]);
  const [filter, setFilter] = useState<"wrong" | "all">("wrong");

  return (
    <Screen onRefresh={state.reload} refreshing={state.loading}>
      <Load state={state} label="Marking your test...">
        {({ full, report }) => {
          const r = full.result;
          const isDrill = full.session.kind === "drill";
          const wrongCount = full.review.filter((x) => !x.correct).length;
          const shown = full.review.filter((x) => (filter === "all" ? true : !x.correct));
          return (
            <>
              {full.session.autoSubmitted ? <Banner text="Time ran out, so your test was submitted automatically with the answers saved." /> : null}
              {badges.length > 0 ? (
                <Card>
                  <T bold>New badge{badges.length > 1 ? "s" : ""} earned!</T>
                  <Row wrap>
                    {badges.map((b) => (
                      <Pill key={b.code} text={b.name} fill="accentGold" on="onAccentGold" />
                    ))}
                  </Row>
                </Card>
              ) : null}

              <Card>
                <T variant="small" tone="secondary">
                  {full.session.kind === "full_mock" ? "Full mock" : full.session.kind === "diagnostic" ? "Diagnostic" : "Practice"} result
                </T>
                <T variant="display">
                  {isDrill ? `${Math.round(r.overallPercent)}%` : `${r.totalPoints} / ${r.totalMax}`}
                </T>
                <T tone="secondary">{full.review.length - wrongCount} of {full.review.length} correct</T>
                {!isDrill ? (
                  r.countsTowardPrediction ? (
                    <Pill text="Counts towards your predicted score" fill="surface" icon="✓" />
                  ) : (
                    <Banner text={`Not counted towards your predicted score: ${r.notCountedBecause.join(" ") || "this test type does not count."}`} />
                  )
                ) : null}
              </Card>

              <Section title="By subject">
                {r.subjects.map((s) => (
                  <Card key={s.code}>
                    <Row style={{ justifyContent: "space-between" }}>
                      <T bold>{s.code.replace(/_/g, " ")}</T>
                      <T bold>{Math.round(s.percent)}%</T>
                    </Row>
                    <ProgressBar value={s.correct} max={Math.max(1, s.total)} label={`${s.code}: ${s.correct} of ${s.total} correct`} />
                    <T variant="small" tone="secondary">
                      {s.correct} correct · {s.answered - s.correct} wrong · {s.total - s.answered} not answered
                    </T>
                  </Card>
                ))}
              </Section>

              <Section title="Where you lost marks">
                {report.result.topicLoss.length === 0 ? (
                  <T tone="secondary">No marks lost. Brilliant!</T>
                ) : (
                  report.result.topicLoss.slice(0, 10).map((t: { topicId: string; topic: string; subject: string; wrong: number; questions: number; marksLost: number }) => (
                    <Card key={t.topicId}>
                      <T bold>{t.topic}</T>
                      <T tone="secondary">
                        {t.subject.replace(/_/g, " ")} · {t.wrong} of {t.questions} wrong
                      </T>
                    </Card>
                  ))
                )}
                {report.locked ? (
                  <Banner
                    text={`${report.locked.message ?? "The full report shows every topic, time management and worked solutions."}${report.locked.moreWeakTopics ? ` ${report.locked.moreWeakTopics} more weak topics are waiting.` : ""}`}
                    action={<Button label="Unlock the full report" kind="secondary" small onPress={() => router.push("/(app)/plans")} />}
                  />
                ) : null}
              </Section>

              {report.weakTopics?.length ? (
                <Section title="Fix these first">
                  {report.weakTopics.map((w: { topicId: string; topic: string }) => (
                    <Pill key={w.topicId} text={w.topic} />
                  ))}
                </Section>
              ) : null}

              {report.timeManagement ? (
                <Section title="Time management">
                  <Card>
                    {Object.entries(report.timeManagement as Record<string, unknown>)
                      .filter(([, v]) => typeof v === "string" || typeof v === "number")
                      .map(([k, v]) => (
                        <T key={k} tone="secondary">
                          {k.replace(/([A-Z])/g, " $1").toLowerCase()}: {String(v)}
                        </T>
                      ))}
                  </Card>
                </Section>
              ) : null}

              <Row wrap>
                {!isDrill ? <Button label="See predicted score" onPress={() => router.push("/(app)/prediction")} /> : null}
                <Button label="Share my result" kind="secondary" onPress={() => router.push({ pathname: "/(app)/share", params: { sessionId } })} />
                <Button label="Back to home" kind="ghost" onPress={() => router.replace("/(app)/(tabs)")} />
              </Row>

              <Section title="Review your answers">
                <Row wrap>
                  <Button label={`Wrong only (${wrongCount})`} kind={filter === "wrong" ? "primary" : "secondary"} small onPress={() => setFilter("wrong")} />
                  <Button label="All questions" kind={filter === "all" ? "primary" : "secondary"} small onPress={() => setFilter("all")} />
                </Row>
                {shown.map((q) => (
                  <Card key={q.questionId}>
                    <Row style={{ justifyContent: "space-between" }}>
                      <T bold>Question {q.position}</T>
                      <AnswerBadge state={q.selectedPosition === null ? "unanswered" : q.correct ? "correct" : "wrong"} />
                    </Row>
                    <MathText text={q.stem} />
                    <View style={{ gap: 6 }}>
                      {q.options.map((o, i) => (
                        <Row key={i} gap={8} style={{ alignItems: "flex-start" }}>
                          <T bold tone={i === q.correctPosition ? "success" : i === q.selectedPosition ? "error" : "secondary"}>
                            {i === q.correctPosition ? "✓" : i === q.selectedPosition ? "✗" : " "} {LETTERS[i]}.
                          </T>
                          <View style={{ flex: 1 }}>
                            <MathText text={o} tone={i === q.correctPosition ? "success" : i === q.selectedPosition ? "error" : "primary"} />
                          </View>
                        </Row>
                      ))}
                    </View>
                    {q.explanation.short ? <MathText text={q.explanation.short} tone="secondary" /> : null}
                    {q.explanation.wrongOption ? <MathText text={`Why your answer was not right: ${q.explanation.wrongOption}`} tone="secondary" /> : null}
                    {q.explanation.workedSolution ? <MathText text={q.explanation.workedSolution} /> : null}
                    {q.explanation.fullAvailableOnUpgrade ? <Button label="See the worked solution" kind="secondary" small onPress={() => router.push("/(app)/plans")} /> : null}
                    <ReportQuestion questionId={q.questionId} />
                  </Card>
                ))}
              </Section>
            </>
          );
        }}
      </Load>
    </Screen>
  );
}
