import { useRouter } from "expo-router";
import { api } from "../../../lib/api";
import { useAuth } from "../../../lib/auth";
import { EXAM_LABEL, useExams } from "../../../lib/exams";
import { useAsync } from "../../../lib/hooks";
import { disablePush } from "../../../lib/push";
import { Button, Card, ExamSwitch, Pill, Row, Screen, Section, T } from "../../../ui";

interface Item {
  title: string;
  hint: string;
  href: string;
}

const GROUPS: { title: string; items: Item[] }[] = [
  {
    title: "My learning",
    items: [
      { title: "My target score", hint: "Pick a school and course to aim for", href: "/(app)/target" },
      { title: "Score prediction", hint: "Where you are heading", href: "/(app)/prediction" },
      { title: "Readiness report", hint: "What to fix before the exam", href: "/(app)/readiness" },
      { title: "Mistake notebook", hint: "Questions you got wrong", href: "/(app)/mistakes" },
      { title: "Class work", hint: "Your classes and tests from teachers", href: "/(app)/classroom" },
    ],
  },
  {
    title: "Rewards and friends",
    items: [
      { title: "Rewards", hint: "Badges, XP and your rank", href: "/(app)/rewards" },
      { title: "Invite friends", hint: "Earn free days when friends join", href: "/(app)/referrals" },
      { title: "Share my progress", hint: "Make a card for WhatsApp or Instagram", href: "/(app)/share" },
      { title: "Send my real result", hint: "Tell us how you did and earn a reward", href: "/(app)/real-result" },
    ],
  },
  {
    title: "Plan and payments",
    items: [
      { title: "Plans", hint: "See what each plan gives you", href: "/(app)/plans" },
      { title: "I have a voucher", hint: "Use a code from your school or a friend", href: "/(app)/voucher" },
      { title: "My payments", hint: "Past payments and receipts", href: "/(app)/payments" },
    ],
  },
  {
    title: "Account",
    items: [
      { title: "Settings", hint: "Text size, theme, reminders", href: "/(app)/settings" },
      { title: "Your data and privacy", hint: "Download or delete your data", href: "/(app)/privacy" },
    ],
  },
];

export default function Me() {
  const router = useRouter();
  const { me, signOut } = useAuth();
  const { exams, current } = useExams();
  const inbox = useAsync(() => api.notifications.inbox(), []);
  const unread = inbox.data?.unread ?? 0;

  const leave = async () => {
    await disablePush().catch(() => undefined);
    await signOut();
  };

  return (
    <Screen onRefresh={inbox.reload}>
      <Card>
        <T variant="headline">{me?.nickname}</T>
        {me?.age != null ? <T tone="secondary">Age {me.age}</T> : null}
        {me?.profile?.classLevel ? <T tone="secondary">{me.profile.classLevel}</T> : null}
        {exams.length > 0 ? (
          <Row wrap>
            {exams.map((e) => (
              <Pill key={e.exam} text={EXAM_LABEL[e.exam]} icon={e.exam === current?.exam ? "✓" : undefined} />
            ))}
          </Row>
        ) : null}
        <ExamSwitch />
      </Card>

      <Card onPress={() => router.push("/(app)/notifications")} label={unread ? `Messages, ${unread} new` : "Messages"}>
        <Row style={{ justifyContent: "space-between" }}>
          <T bold>Messages</T>
          {unread > 0 ? <Pill text={`${unread} new`} fill="primary" on="onPrimary" icon="●" /> : null}
        </Row>
        <T tone="secondary">Reminders and updates</T>
      </Card>

      {GROUPS.map((g) => (
        <Section key={g.title} title={g.title}>
          {g.items.map((i) => (
            <Card key={i.href} onPress={() => router.push(i.href as never)} label={`${i.title}. ${i.hint}`}>
              <T bold>{i.title}</T>
              <T tone="secondary">{i.hint}</T>
            </Card>
          ))}
        </Section>
      ))}

      <Button label="Sign out" kind="secondary" onPress={() => void leave()} />
    </Screen>
  );
}
