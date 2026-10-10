import { useState } from "react";
import { Doc } from "@a1/client";
import { api } from "../../lib/api";
import { useExams } from "../../lib/exams";
import { useAction, useAsync } from "../../lib/hooks";
import { Banner, Button, Card, ExamSwitch, Field, Load, Loading, Row, Screen, Section, T, Title } from "../../ui";

export default function Target() {
  const { current } = useExams();
  const exam = current?.exam;
  const target = useAsync(() => (exam ? api.onboarding.target(exam) : Promise.resolve(null)), [exam]);
  const [query, setQuery] = useState("");
  const [score, setScore] = useState("");
  const [results, setResults] = useState<Doc[] | null>(null);

  const search = useAction(async () => {
    if (!exam) return;
    setResults(await api.onboarding.cutoffs({ exam, query: query.trim() || undefined }));
  });
  const pick = useAction(async (cutoffId: string) => {
    if (!exam) return;
    await api.onboarding.setTarget({ exam, cutoffId });
    setResults(null);
    await target.reload();
  });
  const manual = useAction(async () => {
    if (!exam) return;
    await api.onboarding.setTarget({ exam, score: Number(score) });
    setScore("");
    await target.reload();
  });
  const clear = useAction(async () => {
    if (!exam) return;
    await api.onboarding.clearTarget(exam);
    await target.reload();
  });

  if (!exam) return <Loading />;
  const graded = exam === "WASSCE" || exam === "NECO";
  return (
    <Screen>
      <Title text="My target" />
      <ExamSwitch />
      {graded ? (
        <Card>
          <T bold>Your goal: five credits</T>
          <T tone="secondary">For WASSCE and NECO the goal is at least five credits (C6 or better), including English and Mathematics. Your predicted grades show how close you are.</T>
        </Card>
      ) : (
        <>
          <Load state={target}>
            {(t) =>
              t && t.score != null ? (
                <Card>
                  <T variant="small" tone="secondary">Your target</T>
                  <T variant="display">{t.score}</T>
                  {t.institution ? <T tone="secondary">{t.course} at {t.institution}{t.cutoffYear ? ` (${t.cutoffYear} cut-off ${t.cutoffMinScore})` : ""}</T> : null}
                  <Button label="Remove target" kind="ghost" small busy={clear.busy} onPress={() => void clear.run()} />
                </Card>
              ) : (
                <Banner text="You have no target yet. Pick a school and course, or type a score." />
              )
            }
          </Load>
          <Section title="Find a school and course">
            <Card>
              <Field label="School or course" value={query} onChangeText={setQuery} placeholder="e.g. Unilag, Medicine" returnKeyType="search" onSubmitEditing={() => void search.run()} />
              <Button label="Search cut-off marks" onPress={() => void search.run()} busy={search.busy} />
              {search.error || pick.error ? <T tone="error">{search.error ?? pick.error}</T> : null}
            </Card>
            {results?.length === 0 ? <T tone="secondary">Nothing found. Try another word, or type your own score below.</T> : null}
            {results?.map((r) => (
              <Card key={r.id} onPress={() => void pick.run(r.id)} label={`${r.course} at ${r.institution}`}>
                <T bold>{r.course}</T>
                <T tone="secondary">{r.institutionShort ?? r.institution} · {r.year} cut-off {r.minScore}</T>
                <T variant="small" tone="secondary">Tap to set your target to {Math.ceil(r.minScore)}</T>
              </Card>
            ))}
          </Section>
          <Section title="Or type a score">
            <Card>
              <Row>
                <Field label="Target score" value={score} onChangeText={(v) => setScore(v.replace(/\D/g, ""))} keyboardType="number-pad" maxLength={3} />
              </Row>
              {manual.error ? <T tone="error">{manual.error}</T> : null}
              <Button label="Save target" onPress={() => void manual.run()} busy={manual.busy} disabled={!score} />
            </Card>
          </Section>
        </>
      )}
    </Screen>
  );
}
