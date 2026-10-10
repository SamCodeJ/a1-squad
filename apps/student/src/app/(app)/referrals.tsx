import { Doc } from "@a1/client";
import { api } from "../../lib/api";
import { shareText } from "../../lib/links";
import { useAsync } from "../../lib/hooks";
import { Button, Card, Load, Pill, Row, Screen, Section, T, Title } from "../../ui";

const STATUS: Record<string, string> = { signed_up: "Signed up", diagnostic_done: "Did the diagnostic", rewarded: "You earned your reward", not_rewarded: "No reward" };

export default function Referrals() {
  const state = useAsync(() => api.sharing.referrals(), []);
  return (
    <Screen onRefresh={state.reload}>
      <Title text="Invite friends" />
      <Load state={state}>
        {(r) => (
          <>
            <Card>
              <T tone="secondary">
                When a friend joins with your link and finishes their diagnostic, you get {r.reward.daysPerFriend} days of full access. Up to {r.reward.monthlyCap} friends a month.
              </T>
              <T variant="small" tone="secondary">Your code</T>
              <T variant="headline">{r.code}</T>
              {r.link ? (
                <Button label="Share my invite" onPress={() => void shareText("Join me on A1 Squad and get ready for your exam. Start with a free diagnostic test.", r.link)} />
              ) : null}
            </Card>
            <Row wrap>
              <Pill text={`${r.totals.signedUp + r.totals.diagnosticDone + r.totals.rewarded} joined`} />
              <Pill text={`${r.daysEarned} days earned`} fill="accentGold" on="onAccentGold" />
              <Pill text={`${r.thisMonth.remaining} rewards left this month`} />
            </Row>
            <Section title="Your friends">
              {r.friends.length === 0 ? <T tone="secondary">No one yet. Share your link!</T> : null}
              {r.friends.map((f: Doc) => (
                <Card key={`${f.nickname}-${f.joinedOn}`}>
                  <T bold>{f.nickname}</T>
                  <T tone="secondary">{STATUS[f.status] ?? f.status} · joined {f.joinedOn}</T>
                </Card>
              ))}
            </Section>
          </>
        )}
      </Load>
    </Screen>
  );
}
