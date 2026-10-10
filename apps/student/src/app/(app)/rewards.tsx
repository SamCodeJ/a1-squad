import { useRouter } from "expo-router";
import { Doc } from "@a1/client";
import { api } from "../../lib/api";
import { useAsync } from "../../lib/hooks";
import { Button, Card, Load, Pill, ProgressBar, Row, Screen, Section, T, Title } from "../../ui";

export default function Rewards() {
  const router = useRouter();
  const xp = useAsync(() => api.rewards.xp(), []);
  const streak = useAsync(() => api.rewards.streak(), []);
  const badges = useAsync(() => api.rewards.badges(), []);

  return (
    <Screen
      onRefresh={async () => {
        await Promise.all([xp.reload(), streak.reload(), badges.reload()]);
      }}
    >
      <Title text="XP and badges" />
      <Load state={xp}>
        {(x) => (
          <Card>
            <T variant="small" tone="secondary">Your rank</T>
            <T variant="headline">{x.rank.name}</T>
            <T tone="secondary">{x.totalXp} XP · {x.points} practice points to spend on hints</T>
            {x.next ? (
              <>
                <ProgressBar value={x.rank.progressPercent} max={100} label={`${x.rank.progressPercent}% of the way to ${x.next.name}`} />
                <T tone="secondary">{x.next.xpToGo} XP to {x.next.name}</T>
              </>
            ) : (
              <T tone="secondary">Top rank. Legend!</T>
            )}
            <T variant="small" tone="secondary">
              Today: {x.todayXp} of {x.dailyCap} XP. XP comes from questions you get right the first time.
            </T>
          </Card>
        )}
      </Load>

      <Load state={streak}>
        {(s) => (
          <Card>
            <T variant="small" tone="secondary">Streak</T>
            <T variant="headline">{s.current} days</T>
            <T tone="secondary">Longest: {s.longest} days · Streak freezes: {s.freezesHeld}</T>
            {s.endsTonight && !s.practisedToday ? <T tone="error">Your streak ends tonight. Do a short drill to keep it.</T> : null}
            {s.practisedToday ? <Pill text="You practised today" icon="✓" /> : null}
            <Button label="Practise now" small onPress={() => router.push("/(app)/(tabs)/practice")} />
          </Card>
        )}
      </Load>

      <Load state={badges}>
        {(b) => (
          <>
            <Section title={`Badges earned (${b.earned.length})`}>
              {b.earned.length === 0 ? <T tone="secondary">None yet. Your first diagnostic earns one.</T> : null}
              {b.earned.map((x: Doc) => (
                <Card key={`${x.code}-${x.topicId ?? ""}`}>
                  <Row>
                    <Pill text={x.name} fill="accentGold" on="onAccentGold" />
                  </Row>
                  <T tone="secondary">{x.description}</T>
                  <T variant="small" tone="secondary">Earned {String(x.earnedAt).slice(0, 10)}</T>
                </Card>
              ))}
            </Section>
            <Section title="Still to earn">
              {b.toEarn.map((x: Doc) => (
                <Card key={x.code}>
                  <T bold>{x.name}</T>
                  <T tone="secondary">{x.description}</T>
                </Card>
              ))}
            </Section>
          </>
        )}
      </Load>
    </Screen>
  );
}
