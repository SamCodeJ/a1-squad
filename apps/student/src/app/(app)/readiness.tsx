import { useRouter } from "expo-router";
import { Doc } from "@a1/client";
import { api } from "../../lib/api";
import { useExams } from "../../lib/exams";
import { useAction, useAsync } from "../../lib/hooks";
import { saveFile } from "../../lib/files";
import { Button, Card, ExamSwitch, Load, Loading, ReadinessBadge, Screen, Section, T, Title } from "../../ui";

export default function Readiness() {
  const router = useRouter();
  const { current } = useExams();
  const exam = current?.exam;
  const state = useAsync(() => (exam ? api.reports.readiness(exam) : Promise.resolve(null)), [exam]);

  const pdf = useAction(async () => {
    if (!exam) return;
    let job = await api.reports.readinessPdf(exam);
    // the server makes the PDF in the background; look a few times
    for (let i = 0; i < 10 && job.status !== "done" && job.status !== "failed"; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      job = await api.reports.job(job.id);
    }
    if (job.status !== "done") throw new Error("not ready");
    const file = await api.reports.jobFile(job.id);
    await saveFile(file.bytes, "a1-squad-readiness-report.pdf", file.contentType);
  });

  if (!exam) return <Loading />;
  return (
    <Screen onRefresh={state.reload}>
      <Title text="Readiness check" />
      <ExamSwitch />
      <Load state={state}>
        {(r) => {
          if (!r) return null;
          if (r.locked) {
            return (
              <Card>
                <T bold>Ready, Ready with work or High risk</T>
                <T tone="secondary">{r.message}</T>
                <Button label="See passes" onPress={() => router.push("/(app)/plans")} />
              </Card>
            );
          }
          return (
            <>
              <Card>
                <ReadinessBadge level={r.readiness.level} />
                <T>{r.message}</T>
                {r.readiness.reasons.map((x: string) => (
                  <T key={x} tone="secondary">
                    • {x}
                  </T>
                ))}
              </Card>
              {r.weakTopics?.length ? (
                <Section title="Fix these first">
                  {r.weakTopics.map((w: Doc) => (
                    <Card key={w.topicId}>
                      <T bold>{w.topic}</T>
                      <T tone="secondary">
                        {String(w.subject).replace(/_/g, " ")} · {w.accuracyPercent}% right · about {Math.round(w.marksRecoverable)} marks to win back
                      </T>
                    </Card>
                  ))}
                </Section>
              ) : null}
              {pdf.error ? <T tone="error">{pdf.error}</T> : null}
              <Button label="Download as PDF" kind="secondary" busy={pdf.busy} onPress={() => void pdf.run()} />
              <Button label="Take another mock" onPress={() => router.push("/(app)/test/new")} />
            </>
          );
        }}
      </Load>
    </Screen>
  );
}