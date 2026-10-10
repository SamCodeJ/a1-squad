import { useRouter } from "expo-router";
import { useState } from "react";
import { api } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { shareText } from "../../lib/links";
import { useAction } from "../../lib/hooks";
import { Banner, Button, Card, Field, Screen, Section, T, Title } from "../../ui";

/** Under 18: a parent or guardian has to confirm the account. The code goes to THEIR phone, never ours to read. */
export default function Consent() {
  const router = useRouter();
  const { me, refresh } = useAuth();
  const [phone, setPhone] = useState("");
  const [requestId, setRequestId] = useState<string | null>(null);
  const [resent, setResent] = useState(false);
  const [checked, setChecked] = useState(false);

  const send = useAction(async () => {
    const r = await api.consent.requestParent(phone.trim());
    setRequestId(r.requestId);
  });
  const resend = useAction(async () => {
    if (requestId) await api.consent.resend(requestId);
    setResent(true);
  });
  const invite = useAction(async () => {
    const r = await api.consent.parentInvite();
    await shareText(`Please link to my A1 Squad account so you can follow my progress. Use the code ${r.code}.`);
  });
  const check = useAction(async () => {
    const m = await refresh();
    setChecked(true);
    if (m && !m.consentRequired) router.replace("/(app)/(tabs)");
  });

  return (
    <Screen>
      <Title text="Ask a parent" />
      {!me?.consentRequired ? (
        <>
          <Banner text="Your account is confirmed. Thank you!" />
          <Button label="Go home" onPress={() => router.replace("/(app)/(tabs)")} />
        </>
      ) : (
        <>
          <T tone="secondary">
            Because you are under 18, a parent or guardian needs to say yes. Until then you can take the diagnostic test. Groups, leaderboards and sharing are switched on once they confirm.
          </T>
          {!requestId ? (
            <Card>
              <Field label="Your parent or guardian's phone number" value={phone} onChangeText={setPhone} keyboardType="phone-pad" placeholder="0803 123 4567" help="We text them a link and a 6-digit code. We never use this number for anything else." />
              {send.error ? <T tone="error">{send.error}</T> : null}
              <Button label="Send to my parent" onPress={() => void send.run()} busy={send.busy} disabled={phone.replace(/\D/g, "").length < 10} />
            </Card>
          ) : (
            <Card>
              <T bold>Sent!</T>
              <T tone="secondary">Ask your parent to open the text message, read what they are agreeing to, and type the code. This page does not show the code to you.</T>
              {checked ? <T tone="secondary">Not confirmed yet.</T> : null}
              <Button label="I have asked them, check now" onPress={() => void check.run()} busy={check.busy} />
              <Button label={resent ? "Sent again" : "Send the text again"} kind="secondary" onPress={() => void resend.run()} busy={resend.busy} disabled={resent} />
              {resend.error ? <T tone="error">{resend.error}</T> : null}
            </Card>
          )}
          <Section title="Does your parent have an A1 Squad account?">
            <Card>
              <T tone="secondary">They can link to you with a code and follow your progress.</T>
              {invite.error ? <T tone="error">{invite.error}</T> : null}
              <Button label="Send my parent a code" kind="secondary" onPress={() => void invite.run()} busy={invite.busy} />
            </Card>
          </Section>
        </>
      )}
    </Screen>
  );
}
