import { Redirect, useRouter } from "expo-router";
import { View } from "react-native";
import { useAuth } from "../../../lib/auth";
import { api } from "../../../lib/api";
import { EXAM_LABEL, useExams } from "../../../lib/exams";
import { useAsync } from "../../../lib/hooks";
import { Banner, Button, Card, ExamSwitch, Load, Loading, Pill, ProgressBar, Row, Screen, Section, T } from "../../../ui";

export default function Home() {
  const router = useRouter();
  const { me, offline } = useAuth();
  const { loaded, current } = useExams();
  const exam = current?.exam;
  const home = useAsync(() => api.rewards.home(exam), [exam]);

  if (!loaded) return <Loading />;
  if (!current) return <Redirect href="/(app)/onboarding" />;

  return (
    <Screen onRefresh={home.reload} refreshing={home.loading}>
      <T variant="headline">Hi {me?.nickname}</T>
      <ExamSwitch />
      {offline ? <Banner text="You are offline. You can see what is saved on this phone; new results appear when you reconnect." /> : null}
      {me?.consentRequired ? (
        <Banner
          text="A parent or guardian needs to confirm your account. Until then you can take the diagnostic test."
          action={<Button label="Ask my parent" kind="secondary" small onPress={() => router.push("/(app)/consent")} />}
        />
      ) : null}

      <Load state={home}>
        {(h) => (
          <>
            <Card>
              <T variant="small" tone="secondary">
                {EXAM_LABEL[current.exam]} countdown
              </T>
              {h.countdown?.daysLeft != null ? (
                <T variant="display">{h.countdown.daysLeft} days</T>
              ) : (
                <T bold>{h.countdown?.note ?? "The exam date has not been announced yet."}</T>
              )}
              {h.countdown?.examDate ? <T tone="secondary">Exam date: {h.countdown.examDate}</T> : null}
            </Card>

            <Row wrap>
              <Pill text={`${h.streak.current} day streak`} fill="accentGold" on="onAccentGold" icon="🔥" />
              <Pill text={`${h.xp.rank?.name ?? "Rookie"} · ${h.xp.totalXp ?? 0} XP`} fill="accentGold" on="onAccentGold" />
            </Row>
            {h.streak.endsTonight && !h.streak.practisedToday ? <Banner text="Your streak ends tonight. A short drill keeps it going." /> : null}

            <Card>
              <T bold>Today's goal</T>
              <ProgressBar value={h.dailyTarget.answeredToday} max={h.dailyTarget.questions} label={`${h.dailyTarget.answeredToday} of ${h.dailyTarget.questions} questions today`} />
              <T tone="secondary">
                {h.dailyTarget.done ? "Goal reached. Well done!" : `${h.dailyTarget.answeredToday} of ${h.dailyTarget.questions} questions`}
              </T>
              <Button label="Start today's practice" onPress={() => router.push("/(app)/(tabs)/practice")} />
            </Card>

            <Card onPress={() => router.push("/(app)/qotd")} label="Question of the day">
              <T bold>Question of the day</T>
              <T tone="secondary">{h.questionOfTheDay?.answered ? "Answered. See how everyone did." : "One question, same for everyone. Earn XP."}</T>
            </Card>

            <Section title="Test yourself">
              <Card>
                <T tone="secondary">A diagnostic is a short test that finds your weak topics. Full mocks give you a predicted score.</T>
                <Button label="Take a test" kind="energy" onPress={() => router.push("/(app)/test/new")} />
              </Card>
            </Section>

            {h.recentBadges.length > 0 ? (
              <Section title="Latest badges">
                <View style={{ gap: 8 }}>
                  {h.recentBadges.map((b: { code: string; name: string }) => (
                    <Pill key={b.code} text={b.name} fill="accentGold" on="onAccentGold" />
                  ))}
                </View>
              </Section>
            ) : null}
          </>
        )}
      </Load>
    </Screen>
  );
}
