import { useState } from "react";
import { Pressable, View } from "react-native";
import { api } from "../../lib/api";
import { useExams } from "../../lib/exams";
import { useAction, useAsync } from "../../lib/hooks";
import { useTheme } from "../../lib/theme";
import { AnswerBadge, Card, Load, Loading, MathText, Screen, T, Title } from "../../ui";

const LETTERS = ["A", "B", "C", "D", "E"];

export default function Qotd() {
  const { current } = useExams();
  const { theme } = useTheme();
  const exam = current?.exam;
  const state = useAsync(() => (exam ? api.rewards.qotd(exam) : Promise.resolve(null)), [exam]);
  const [fresh, setFresh] = useState<Record<string, any> | null>(null); // eslint-disable-line @typescript-eslint/no-explicit-any
  const answer = useAction(async (pos: number) => {
    if (!exam) return;
    setFresh(await api.rewards.answerQotd({ exam, selectedPosition: pos }));
  });

  if (!exam) return <Loading />;
  return (
    <Screen onRefresh={state.reload}>
      <Title text="Question of the day" />
      <Load state={state}>
        {(q) => {
          if (!q) return null;
          const r = fresh ?? q.result ?? null;
          return (
            <>
              <T tone="secondary">{String(q.question.subject).replace(/_/g, " ")} · same question for everyone today</T>
              <Card>
                <MathText text={q.question.stem} />
              </Card>
              <View style={{ gap: 10 }}>
                {q.question.options.map((o: string, i: number) => {
                  const chosen = r?.selectedPosition === i;
                  const right = r?.correctPosition === i;
                  return (
                    <Pressable
                      key={i}
                      disabled={!!r || answer.busy}
                      accessibilityRole="button"
                      accessibilityLabel={`Option ${LETTERS[i]}`}
                      onPress={() => void answer.run(i)}
                      style={{ minHeight: 48, borderWidth: 2, borderRadius: 12, padding: 12, flexDirection: "row", gap: 10, alignItems: "flex-start", borderColor: right ? theme.successText : chosen ? theme.errorText : theme.border, backgroundColor: theme.surface }}
                    >
                      <T bold>{r ? (right ? "✓" : chosen ? "✗" : "") : ""} {LETTERS[i]}.</T>
                      <View style={{ flex: 1 }}>
                        <MathText text={o} />
                      </View>
                    </Pressable>
                  );
                })}
              </View>
              {answer.error ? <T tone="error">{answer.error}</T> : null}
              {r ? (
                <Card>
                  <AnswerBadge state={r.correct ? "correct" : "wrong"} />
                  {r.xp?.awarded ? <T bold>+{r.xp.awarded} XP</T> : null}
                  {r.percentCorrect != null ? <T tone="secondary">{r.percentCorrect}% of {r.answers} students got it right.</T> : null}
                  {r.explanation?.short ? <MathText text={r.explanation.short} /> : null}
                  {r.explanation?.workedSolution ? <MathText text={r.explanation.workedSolution} /> : null}
                  <T variant="small" tone="secondary">A new question comes tomorrow.</T>
                </Card>
              ) : null}
            </>
          );
        }}
      </Load>
    </Screen>
  );
}
