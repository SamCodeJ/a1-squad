import { useRouter } from "expo-router";
import { useState } from "react";
import { Doc } from "@a1/client";
import { api } from "../../../lib/api";
import { EXAM_LABEL, useExams } from "../../../lib/exams";
import { useAction, useAsync } from "../../../lib/hooks";
import { Banner, Board, Button, Card, ExamSwitch, Field, Load, Loading, Row, Screen, Section, T } from "../../../ui";

export default function Squad() {
  const router = useRouter();
  const { current } = useExams();
  const exam = current?.exam;
  const groups = useAsync(() => api.groups.mine(), []);
  const [code, setCode] = useState("");
  const [name, setName] = useState("");

  const join = useAction(async () => {
    const g = await api.groups.join(code.trim());
    setCode("");
    await groups.reload();
    router.push({ pathname: "/(app)/group/[type]/[id]", params: { type: "friends", id: g.id } });
  });
  const create = useAction(async () => {
    if (!exam) return;
    const g = await api.groups.create({ name: name.trim(), exam });
    setName("");
    await groups.reload();
    router.push({ pathname: "/(app)/group/[type]/[id]", params: { type: "friends", id: g.id } });
  });

  if (!exam) return <Loading />;
  return (
    <Screen onRefresh={groups.reload} refreshing={groups.loading}>
      <T variant="headline">Squad</T>
      <ExamSwitch />

      <Section title="My groups">
        <Load state={groups}>
          {(g) =>
            g.groups.length === 0 ? (
              <Card>
                <T tone="secondary">Practise with friends. Make a group, or join one with a code from a friend or your teacher.</T>
              </Card>
            ) : (
              g.groups.map((x: Doc) => (
                <Card key={`${x.type}-${x.id}`} onPress={() => router.push({ pathname: "/(app)/group/[type]/[id]", params: { type: x.type, id: x.id } })} label={x.name}>
                  <T bold>{x.name}</T>
                  <T tone="secondary">
                    {x.type === "class" ? `Class · ${x.school}` : `Friends · ${x.members} students`} · {EXAM_LABEL[x.exam as keyof typeof EXAM_LABEL] ?? x.exam}
                  </T>
                </Card>
              ))
            )
          }
        </Load>
      </Section>

      <Section title="Join a group">
        <Card>
          <Field label="Group code" value={code} onChangeText={setCode} autoCapitalize="characters" autoCorrect={false} maxLength={12} />
          <Button label="Join" onPress={() => void join.run()} busy={join.busy} disabled={code.trim().length < 6} />
          {join.error ? <T tone="error">{join.error}</T> : null}
        </Card>
        <Card onPress={() => router.push("/(app)/classroom")} label="Join a class">
          <T bold>Have a class code from your teacher?</T>
          <T tone="secondary">Join your class and see assignments.</T>
        </Card>
      </Section>

      <Section title="Start a group">
        <Card>
          <Field label="Group name" value={name} onChangeText={setName} maxLength={40} />
          <Button label="Create group" onPress={() => void create.run()} busy={create.busy} disabled={name.trim().length < 2} />
          {create.error ? <T tone="error">{create.error}</T> : null}
        </Card>
      </Section>

      <Section title="Challenge friends">
        <Card onPress={() => router.push("/(app)/share")} label="Share a challenge link">
          <T bold>Send a challenge link</T>
          <T tone="secondary">Friends can play without an account. Nothing is posted for you.</T>
        </Card>
      </Section>

      <Section title="Everyone on A1 Squad">
        <Banner text="Boards show nicknames and numbers only. You can hide yourself in Settings." />
        <Row>
          <Button label="School board" kind="secondary" small onPress={() => router.push("/(app)/leaderboards")} />
        </Row>
        <Board load={(measure, period) => api.rewards.national({ exam, measure, period })} deps={[exam]} />
      </Section>
    </Screen>
  );
}
