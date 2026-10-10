import { useLocalSearchParams, useRouter } from "expo-router";
import { Doc } from "@a1/client";
import { api } from "../../../../lib/api";
import { shareText } from "../../../../lib/links";
import { useAction, useAsync } from "../../../../lib/hooks";
import { Banner, Board, Button, Card, Load, Pill, Row, Screen, Section, T, Title } from "../../../../ui";

export default function GroupScreen() {
  const params = useLocalSearchParams<{ type: string; id: string }>();
  const type = params.type === "class" ? "class" : "friends";
  const id = String(params.id);
  const router = useRouter();
  const members = useAsync(() => api.groups.members(type, id), [type, id]);
  const goals = useAsync(() => api.groups.goals(type, id), [type, id]);
  const challenges = useAsync(() => (type === "friends" ? api.groups.challenges(id) : Promise.resolve({ challenges: [] })), [type, id]);

  const invite = useAction(async () => {
    const r = await api.groups.invite(id);
    await shareText(`Join my study group on A1 Squad. Use the group code ${r.code}.`);
  });
  const leave = useAction(async () => {
    await api.groups.leave(id);
    router.replace("/(app)/(tabs)/groups");
  });
  const start = useAction(async (challengeId: string) => {
    const paper = await api.groups.startChallenge(challengeId);
    router.push({ pathname: "/(app)/test/[id]", params: { id: paper.session.id } });
  });

  return (
    <Screen
      onRefresh={async () => {
        await Promise.all([members.reload(), goals.reload(), challenges.reload()]);
      }}
    >
      <Load state={members}>
        {(m) => (
          <>
            <Title text={m.group.name} />
            <T variant="headline">{m.group.name}</T>

            {challenges.data && challenges.data.challenges.length > 0 ? (
              <Section title="Challenges">
                {start.error ? <Banner text={start.error} tone="error" /> : null}
                {challenges.data.challenges.map((c: Doc) => (
                  <Card key={c.id}>
                    <T bold>{c.title}</T>
                    <T tone="secondary">
                      {c.questions} questions · {String(c.subject).replace(/_/g, " ")} · {c.finished} finished
                    </T>
                    {c.status === "done" ? <Pill text={`You scored ${Math.round(c.myPercent)}%`} icon="✓" /> : null}
                    {c.status === "todo" ? <Button label="Take the challenge" small busy={start.busy} onPress={() => void start.run(c.id)} /> : null}
                    {c.status === "closed" ? <T variant="small" tone="secondary">Closed</T> : null}
                  </Card>
                ))}
              </Section>
            ) : null}

            {goals.data && goals.data.goals.length > 0 ? (
              <Section title="Group goals">
                {goals.data.goals.map((g: Doc) => (
                  <Card key={g.id}>
                    <T bold>{g.title}</T>
                    {g.progress != null && g.target != null ? <T tone="secondary">{g.progress} of {g.target}</T> : null}
                    {g.endsOn ? <T variant="small" tone="secondary">Ends {g.endsOn}</T> : null}
                  </Card>
                ))}
              </Section>
            ) : null}

            <Section title="Leaderboard">
              <Board load={(measure, period) => api.groups.leaderboard(type, id, { measure, period })} deps={[type, id]} />
            </Section>

            <Section title={`Members (${m.members.length})`}>
              <Card>
                {m.members.map((x: Doc) => (
                  <T key={x.nickname}>
                    {x.nickname}
                    {x.role === "owner" ? " · owner" : ""}
                  </T>
                ))}
              </Card>
            </Section>

            {type === "friends" ? (
              <Row wrap>
                <Button label="Invite a friend" onPress={() => void invite.run()} busy={invite.busy} />
                <Button label="Leave group" kind="secondary" onPress={() => void leave.run()} busy={leave.busy} />
              </Row>
            ) : null}
            {invite.error || leave.error ? <T tone="error">{invite.error ?? leave.error}</T> : null}
          </>
        )}
      </Load>
    </Screen>
  );
}
