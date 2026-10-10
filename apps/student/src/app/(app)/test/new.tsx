import { useRouter } from "expo-router";
import { useState } from "react";
import { ApiError, SessionKind } from "@a1/client";
import { api } from "../../../lib/api";
import { useExams } from "../../../lib/exams";
import { useAction, useAsync } from "../../../lib/hooks";
import { Banner, Button, Card, Chip, ExamSwitch, Load, Row, Screen, Section, T } from "../../../ui";

const COUNTS = [5, 10, 20, 30];

export default function NewTest() {
  const router = useRouter();
  const { current } = useExams();
  const exam = current!.exam;
  const avail = useAsync(() => api.sessions.availability(exam), [exam]);
  const [subject, setSubject] = useState<string | null>(null);
  const [count, setCount] = useState(10);
  const [resumeId, setResumeId] = useState<string | null>(null);

  const start = useAction(async (kind: SessionKind) => {
    setResumeId(null);
    try {
      const paper = await api.sessions.start({ kind, exam, subjects: kind === "drill" && subject ? [subject] : undefined, count: kind === "drill" ? count : undefined });
      router.replace({ pathname: "/(app)/test/[id]", params: { id: paper.session.id } });
    } catch (e) {
      if (e instanceof ApiError && e.code === "session_in_progress" && typeof e.details.sessionId === "string") {
        setResumeId(e.details.sessionId);
        return;
      }
      if (e instanceof ApiError && (e.code === "daily_limit_reached" || e.code === "monthly_limit_reached")) {
        throw new ApiError(e.status, e.code, e.message + " Passes unlock more.");
      }
      throw e;
    }
  });

  return (
    <Screen>
      <ExamSwitch />
      {resumeId ? (
        <Banner text="You already have a test in progress." action={<Button label="Continue it" onPress={() => router.replace({ pathname: "/(app)/test/[id]", params: { id: resumeId } })} />} />
      ) : null}
      {start.error ? (
        <Banner text={start.error} action={<Button label="See passes" kind="secondary" small onPress={() => router.push("/(app)/plans")} />} />
      ) : null}
      <Load state={avail}>
        {(a) => (
          <>
            <Section title="Diagnostic">
              <Card>
                <T tone="secondary">About a quarter of the paper, timed to match. It finds your weak topics. A good first step.</T>
                <Button label="Start diagnostic" onPress={() => void start.run("diagnostic")} busy={start.busy} disabled={!a.diagnosticAvailable} />
                {!a.diagnosticAvailable ? <T variant="small" tone="secondary">No questions are ready for your subjects yet. Please check back soon.</T> : null}
              </Card>
            </Section>

            <Section title="Full mock exam">
              <Card>
                <T tone="secondary">The whole paper, with the real time limit and layout. Your result feeds your predicted score.</T>
                {a.quota.fullMocksRemainingThisMonth !== null ? (
                  <T variant="small" tone="secondary">
                    {a.quota.fullMocksRemainingThisMonth > 0 ? `${a.quota.fullMocksRemainingThisMonth} free full mock left this month.` : "You used this month's free full mock."}
                  </T>
                ) : null}
                <Button label="Start full mock" kind="energy" onPress={() => void start.run("full_mock")} busy={start.busy} disabled={!a.fullMockAvailable || !a.fullMockAllowedByPlan} />
                {!a.fullMockAvailable ? (
                  <T variant="small" tone="secondary">
                    A full mock for this subject combination is coming soon. A diagnostic or practice drill is available now.
                  </T>
                ) : null}
                {a.fullMockAvailable && !a.fullMockAllowedByPlan ? <Button label="Unlock more mocks" kind="secondary" small onPress={() => router.push("/(app)/plans")} /> : null}
                {a.selectionProblems.length ? <T variant="small" tone="error">{a.selectionProblems.join(" ")}</T> : null}
              </Card>
            </Section>

            <Section title="Practice drill">
              <Card>
                <T tone="secondary">Pick a subject. You see the answer and an explanation after every question.</T>
                <Row wrap>
                  {a.subjects.map((s) => (
                    <Chip key={s.subject} label={s.subject.replace(/_/g, " ")} selected={subject === s.subject} onPress={() => setSubject(s.subject)} />
                  ))}
                </Row>
                <Row wrap>
                  {COUNTS.map((c) => (
                    <Chip key={c} label={`${c} questions`} selected={count === c} onPress={() => setCount(c)} />
                  ))}
                </Row>
                {a.quota.drillQuestionsRemainingToday !== null ? (
                  <T variant="small" tone="secondary">
                    {a.quota.drillQuestionsRemainingToday} free practice questions left today.
                  </T>
                ) : null}
                <Button label="Start practice" onPress={() => void start.run("drill")} busy={start.busy} disabled={!subject} />
              </Card>
            </Section>

            <Card onPress={() => router.push("/(app)/classroom")} label="Join a class or a teacher's test">
              <T bold>Have a code from your teacher?</T>
              <T tone="secondary">Join a class or a supervised test.</T>
            </Card>
          </>
        )}
      </Load>
    </Screen>
  );
}
