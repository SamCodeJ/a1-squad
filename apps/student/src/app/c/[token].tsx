import { useLocalSearchParams } from "expo-router";
import { api } from "../../lib/api";
import { WEB_URL } from "../../lib/config";
import { useAsync } from "../../lib/hooks";
import { openLink } from "../../lib/links";
import { Button, Card, Load, Screen, T } from "../../ui";

/** A friend's challenge link opened in the app. Anyone can play without an account; the play page is on the web. */
export default function Challenge() {
  const { token } = useLocalSearchParams<{ token: string }>();
  const info = useAsync(() => api.sharing.publicChallenge(String(token)), [token]);
  return (
    <Screen>
      <Load state={info}>
        {(c) => (
          <Card>
            <T variant="title">{c.title}</T>
            <T tone="secondary">
              {c.challenger.nickname} challenged you: {c.questions} {c.subject} questions, {Math.round(c.timeLimitSeconds / 60)} minutes.
            </T>
            <T tone="secondary">{c.played} people have tried it.</T>
            <Button label="Play the challenge" kind="energy" onPress={() => void openLink(`${WEB_URL}/c/${String(token)}`)} />
          </Card>
        )}
      </Load>
    </Screen>
  );
}
