import { useRouter } from "expo-router";
import { useState } from "react";
import { View } from "react-native";
import { ApiError, Doc } from "@a1/client";
import { api } from "../../lib/api";
import { useExams } from "../../lib/exams";
import { useAction, useAsync } from "../../lib/hooks";
import { Banner, Button, Card, Chip, ExamSwitch, Load, Loading, MathText, Row, Screen, T, Title } from "../../ui";

const LETTERS = ["A", "B", "C", "D", "E"];

export default function Mistakes() {
  const router = useRouter();
  const { current } = useExams();
  const exam = current?.exam;
  const [status, setStatus] = useState<"open" | "mastered">("open");
  const state = useAsync(() => api.practice.mistakes({ status, limit: 30 }), [status]);

  const start = useAction(async () => {
    if (!exam) return;
    try {
      const paper = await api.practice.startMistakes({ exam, count: 10 });
      router.push({ pathname: "/(app)/test/[id]", params: { id: paper.session.id } });
    } catch (e) {
      if (e instanceof ApiError && e.code === "session_in_progress" && typeof e.details.sessionId === "string") {
        router.push({ pathname: "/(app)/test/[id]", params: { id: e.details.sessionId } });
        return;
      }
      throw e;
    }
  });

  if (!exam) return <Loading />;
  return (
    <Screen onRefresh={state.reload}>
      <Title text="Mistake bank" />
      <ExamSwitch />
      <Load state={state}>
        {(m) =>
          m.locked ? (
            <Card>
              <T bold>{m.saved} mistakes are saved for you</T>
              <T tone="secondary">The mistake bank keeps every question you got wrong, with the reason, and lets you practise them until they stick. It is part of the paid plans.</T>
              <Button label="See passes" onPress={() => router.push("/(app)/plans")} />
            </Card>
          ) : (
            <>
              <Row wrap>
                <Chip label="Still to fix" selected={status === "open"} onPress={() => setStatus("open")} />
                <Chip label="Mastered" selected={status === "mastered"} onPress={() => setStatus("mastered")} />
              </Row>
              {status === "open" && m.items.length > 0 ? <Button label="Practise my mistakes" kind="energy" busy={start.busy} onPress={() => void start.run()} /> : null}
              {start.error ? <Banner text={start.error} tone="error" /> : null}
              {m.items.length === 0 ? <T tone="secondary">{status === "open" ? "No open mistakes. Brilliant!" : "Nothing mastered yet. Get a mistake right twice and it moves here."}</T> : null}
              {m.items.map((q: Doc) => (
                <Card key={q.questionId}>
                  <T variant="small" tone="secondary">
                    {String(q.subject).replace(/_/g, " ")} · {q.topic} · wrong {q.timesWrong} time{q.timesWrong === 1 ? "" : "s"}
                  </T>
                  <MathText text={q.stem} />
                  <View style={{ gap: 4 }}>
                    {q.options.map((o: string, i: number) => (
                      <Row key={i} gap={8} style={{ alignItems: "flex-start" }}>
                        <T bold tone={i === q.correctIndex ? "success" : i === q.yourAnswerIndex ? "error" : "secondary"}>
                          {i === q.correctIndex ? "✓" : i === q.yourAnswerIndex ? "✗" : " "} {LETTERS[i]}.
                        </T>
                        <View style={{ flex: 1 }}>
                          <MathText text={o} />
                        </View>
                      </Row>
                    ))}
                  </View>
                  {q.whyYourAnswerWasWrong ? <MathText text={`Why your answer was not right: ${q.whyYourAnswerWasWrong}`} tone="secondary" /> : null}
                  {q.workedSolution ? <MathText text={q.workedSolution} /> : null}
                </Card>
              ))}
            </>
          )
        }
      </Load>
    </Screen>
  );
}
