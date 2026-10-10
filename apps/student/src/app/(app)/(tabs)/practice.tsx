import { useRouter } from "expo-router";
import { ApiError, Doc } from "@a1/client";
import { api } from "../../../lib/api";
import { useExams } from "../../../lib/exams";
import { useAction, useAsync } from "../../../lib/hooks";
import { Banner, Button, Card, ExamSwitch, Load, Loading, Pill, Row, Screen, Section, T } from "../../../ui";

const REASON: Record<string, string> = {
  revenge_due: "Questions you got wrong earlier, coming back",
  losing_marks: "A topic where you are losing marks",
  not_started: "A topic you have not tried yet",
};

export default function Practice() {
  const router = useRouter();
  const { current } = useExams();
  const exam = current?.exam;
  const plan = useAsync(() => (exam ? api.practice.plan(exam) : Promise.resolve(null)), [exam]);
  const revenge = useAsync(() => (exam ? api.practice.revenge(exam) : Promise.resolve(null)), [exam]);

  const open = useAction(async (start: () => Promise<{ session: { id: string } }>) => {
    try {
      const paper = await start();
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
    <Screen
      onRefresh={async () => {
        await Promise.all([plan.reload(), revenge.reload()]);
      }}
      refreshing={plan.loading}
    >
      <T variant="headline">Practice</T>
      <ExamSwitch />
      {open.error ? <Banner text={open.error} tone="error" /> : null}

      <Section title="Today's plan">
        <Load state={plan}>
          {(p) =>
            !p || p.items.length === 0 ? (
              <Card>
                <T tone="secondary">Take a diagnostic first. It tells us where you are losing marks, and your plan is built from that.</T>
                <Button label="Take a diagnostic" onPress={() => router.push("/(app)/test/new")} />
              </Card>
            ) : (
              <>
                {p.completed ? <Banner text="Today's plan is done. Brilliant! You can still practise any subject below." /> : null}
                {p.quotaRemaining !== null ? <T variant="small" tone="secondary">{p.quotaRemaining} free practice questions left today.</T> : null}
                {p.items.map((i: Doc) => (
                  <Card key={i.index}>
                    <Row style={{ justifyContent: "space-between" }}>
                      <T bold>{i.kind === "revenge" ? "Revenge round" : i.topic}</T>
                      {i.done ? <Pill text="Done" icon="✓" /> : null}
                    </Row>
                    <T tone="secondary">
                      {i.count} questions{i.subject ? ` · ${String(i.subject).replace(/_/g, " ")}` : ""}
                    </T>
                    <T variant="small" tone="secondary">{REASON[i.reason] ?? ""}</T>
                    {!i.done ? (
                      <Button
                        label={i.sessionId ? "Continue" : "Start"}
                        small
                        busy={open.busy}
                        onPress={() =>
                          void open.run(async () => {
                            if (i.sessionId) return api.sessions.get(i.sessionId);
                            return api.practice.startPlanItem(i.index, exam);
                          })
                        }
                      />
                    ) : null}
                  </Card>
                ))}
              </>
            )
          }
        </Load>
      </Section>

      <Section title="Revenge rounds">
        <Load state={revenge}>
          {(r) =>
            !r ? null : r.locked ? (
              <Card>
                <T tone="secondary">Questions you missed come back after a few days, so they stick. {r.waiting ? `${r.waiting} are waiting for you.` : ""}</T>
                <Button label="Unlock revenge rounds" kind="secondary" small onPress={() => router.push("/(app)/plans")} />
              </Card>
            ) : (
              <Card>
                <T bold>{r.dueToday} due today</T>
                <T tone="secondary">{r.upcoming} more coming up.</T>
                <Button label="Start revenge round" small disabled={r.dueToday === 0} busy={open.busy} onPress={() => void open.run(() => api.practice.startRevenge(exam, 10))} />
              </Card>
            )
          }
        </Load>
      </Section>

      <Section title="More ways to practise">
        <Card onPress={() => router.push("/(app)/test/new")} label="Pick a subject and practise">
          <T bold>Pick a subject</T>
          <T tone="secondary">Drills with instant answers, or a diagnostic or full mock.</T>
        </Card>
        <Card onPress={() => router.push("/(app)/mistakes")} label="Mistake bank">
          <T bold>My mistake bank</T>
          <T tone="secondary">Every question you got wrong, with the reason.</T>
        </Card>
        <Card onPress={() => router.push("/(app)/classroom")} label="My classes">
          <T bold>Class work</T>
          <T tone="secondary">Assignments and tests from your teacher.</T>
        </Card>
      </Section>
    </Screen>
  );
}
