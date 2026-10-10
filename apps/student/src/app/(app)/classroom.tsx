import { useRouter } from "expo-router";
import { useState } from "react";
import { ApiError, Doc } from "@a1/client";
import { api } from "../../lib/api";
import { useAction, useAsync } from "../../lib/hooks";
import { Banner, Button, Card, Field, Load, Pill, Row, Screen, Section, T, Title } from "../../ui";

export default function Classroom() {
  const router = useRouter();
  const classes = useAsync(() => api.studentClasses.mine(), []);
  const work = useAsync(() => api.studentClasses.assignments(), []);
  const sharing = useAsync(() => api.studentClasses.sharing(), []);
  const [classCode, setClassCode] = useState("");
  const [sittingCode, setSittingCode] = useState("");

  const open = (id: string) => router.push({ pathname: "/(app)/test/[id]", params: { id } });
  const joinClass = useAction(async () => {
    await api.studentClasses.join(classCode.trim());
    setClassCode("");
    await Promise.all([classes.reload(), work.reload(), sharing.reload()]);
  });
  const joinSitting = useAction(async () => {
    try {
      const paper = await api.studentClasses.joinSitting(sittingCode.trim());
      open(paper.session.id);
    } catch (e) {
      if (e instanceof ApiError && e.code === "session_in_progress" && typeof e.details.sessionId === "string") return open(e.details.sessionId);
      throw e;
    }
  });
  const start = useAction(async (id: string) => {
    try {
      const paper = await api.studentClasses.startAssignment(id);
      open(paper.session.id);
    } catch (e) {
      if (e instanceof ApiError && e.code === "session_in_progress" && typeof e.details.sessionId === "string") return open(e.details.sessionId);
      throw e;
    }
  });
  const leave = useAction(async (id: string) => {
    await api.studentClasses.leave(id);
    await Promise.all([classes.reload(), work.reload()]);
  });
  const share = useAction(async (on: boolean) => {
    if (on) await api.studentClasses.agreeToShare();
    else await api.studentClasses.stopSharing();
    await sharing.reload();
  });

  return (
    <Screen
      onRefresh={async () => {
        await Promise.all([classes.reload(), work.reload(), sharing.reload()]);
      }}
    >
      <Title text="Class work" />

      <Section title="Work from your teacher">
        <Load state={work}>
          {(w) =>
            w.assignments.length === 0 ? (
              <T tone="secondary">Nothing set yet.</T>
            ) : (
              w.assignments.map((a: Doc) => (
                <Card key={a.id}>
                  <T bold>{a.title}</T>
                  <T tone="secondary">
                    {a.class} · {a.questions} questions · due {String(a.dueAt).slice(0, 10)}
                  </T>
                  {a.status === "done" ? <Pill text={`Done: ${Math.round(a.percent)}%`} icon="✓" /> : null}
                  {a.status === "overdue" ? <Pill text="Late. You can still do it." icon="!" /> : null}
                  {a.status !== "done" ? <Button label="Start" small onPress={() => void start.run(a.id)} busy={start.busy} /> : null}
                </Card>
              ))
            )
          }
        </Load>
        {start.error ? <T tone="error">{start.error}</T> : null}
      </Section>

      <Section title="Join">
        <Card>
          <Field label="Class code" value={classCode} onChangeText={setClassCode} autoCapitalize="characters" autoCorrect={false} />
          <Button label="Join class" onPress={() => void joinClass.run()} busy={joinClass.busy} disabled={classCode.trim().length < 6} />
          {joinClass.error ? <T tone="error">{joinClass.error}</T> : null}
        </Card>
        <Card>
          <Field label="Test code (your teacher gives this in class)" value={sittingCode} onChangeText={setSittingCode} autoCapitalize="characters" autoCorrect={false} />
          <Button label="Join the test" kind="energy" onPress={() => void joinSitting.run()} busy={joinSitting.busy} disabled={sittingCode.trim().length < 4} />
          {joinSitting.error ? <T tone="error">{joinSitting.error}</T> : null}
        </Card>
      </Section>

      <Section title="My classes">
        <Load state={classes}>
          {(c) =>
            (c.classes ?? []).length === 0 ? (
              <T tone="secondary">You are not in a class yet.</T>
            ) : (
              c.classes.map((x: Doc) => (
                <Card key={x.id}>
                  <T bold>{x.name}</T>
                  {x.school ? <T tone="secondary">{x.school}</T> : null}
                  <Row>
                    <Button label="Leave class" kind="ghost" small onPress={() => void leave.run(x.id)} busy={leave.busy} />
                  </Row>
                </Card>
              ))
            )
          }
        </Load>
      </Section>

      <Section title="Sharing with your school">
        <Load state={sharing}>
          {(s) => (
            <Card>
              {s.school ? (
                <>
                  <T tone="secondary">
                    {s.school} has a licence for you. Your teachers and school can see your progress only if you agree. {s.canDecideAlone ? "This is your choice." : "Because you are under 18, a parent or guardian decides this."}
                  </T>
                  <Pill text={s.sharing ? "Sharing is ON" : "Sharing is OFF"} icon={s.sharing ? "✓" : "–"} />
                  {s.canDecideAlone ? <Button label={s.sharing ? "Stop sharing" : "Share my progress with my school"} kind="secondary" small onPress={() => void share.run(!s.sharing)} busy={share.busy} /> : null}
                </>
              ) : (
                <T tone="secondary">Nothing is shared. You have no school licence seat.</T>
              )}
              {share.error ? <Banner text={share.error} tone="error" /> : null}
            </Card>
          )}
        </Load>
      </Section>
    </Screen>
  );
}
