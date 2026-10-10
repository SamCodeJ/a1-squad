import { useEffect, useState } from "react";
import { Platform } from "react-native";
import { api } from "../../lib/api";
import { useAction, useAsync } from "../../lib/hooks";
import { disablePush, enablePush } from "../../lib/push";
import { TextSize, ThemePreference, useTheme } from "../../lib/theme";
import { Banner, Button, Card, Chip, Field, Load, Row, Screen, Section, T, Title, Toggle } from "../../ui";

const THEMES: { value: ThemePreference; label: string }[] = [
  { value: "system", label: "Same as phone" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];
const SIZES: { value: TextSize; label: string }[] = [
  { value: "normal", label: "Normal" },
  { value: "large", label: "Large" },
  { value: "larger", label: "Larger" },
];

export default function Settings() {
  const { prefs, setTheme, setTextSize } = useTheme();
  const notif = useAsync(() => api.notifications.settings(), []);
  const vis = useAsync(() => api.rewards.leaderboardVisibility(), []);
  const [time, setTime] = useState("");
  const [pushNote, setPushNote] = useState<string | null>(null);

  useEffect(() => {
    if (notif.data) setTime(notif.data.reminderTime ?? "");
  }, [notif.data]);

  const save = useAction(async (patch: Record<string, unknown>) => {
    await api.notifications.saveSettings(patch);
    await notif.reload();
  });
  const push = useAction(async (on: boolean) => {
    if (on) {
      const r = await enablePush();
      setPushNote(
        r === "enabled"
          ? null
          : r === "denied"
            ? "Notifications are blocked for this app. You can allow them in your phone's settings."
            : r === "unsupported"
              ? "Notifications are available in the Android app."
              : "We could not switch notifications on. Check your connection and try again.",
      );
      if (r !== "enabled") return;
    } else {
      await disablePush();
    }
    await api.notifications.saveSettings({ pushEnabled: on });
    await notif.reload();
  });
  const visible = useAction(async (v: boolean) => {
    await api.rewards.setLeaderboardVisibility(v);
    await vis.reload();
  });
  const validTime = /^([01]\d|2[0-3]):[0-5]\d$/.test(time);

  return (
    <Screen>
      <Title text="Settings" />

      <Section title="Look and size">
        <Card>
          <T bold>Colour theme</T>
          <Row wrap>
            {THEMES.map((o) => (
              <Chip key={o.value} label={o.label} selected={prefs.theme === o.value} onPress={() => setTheme(o.value)} />
            ))}
          </Row>
          <T bold>Text size</T>
          <T variant="small" tone="secondary">
            This adds to the font size you chose in your phone's settings.
          </T>
          <Row wrap>
            {SIZES.map((o) => (
              <Chip key={o.value} label={o.label} selected={prefs.textSize === o.value} onPress={() => setTextSize(o.value)} />
            ))}
          </Row>
        </Card>
      </Section>

      <Section title="Reminders">
        <Load state={notif}>
          {(n) => (
            <Card>
              <Toggle label="Notifications on this phone" value={!!n.pushEnabled} onChange={(v) => void push.run(v)} disabled={push.busy || Platform.OS === "web"} help={Platform.OS === "web" ? "Available in the Android app." : undefined} />
              <Toggle label="Daily practice reminder" value={!!n.remindersEnabled} onChange={(v) => void save.run({ remindersEnabled: v })} disabled={save.busy} />
              <Field label="Reminder time (24 hour, like 18:30)" value={time} onChangeText={setTime} keyboardType="numbers-and-punctuation" placeholder="18:30" error={time && !validTime ? "Use hours:minutes, like 18:30" : null} />
              <Button label="Save time" kind="secondary" small onPress={() => void save.run({ reminderTime: time || null })} disabled={!!time && !validTime} busy={save.busy} />
              <Toggle label="Offers and news" value={!!n.promoEnabled} onChange={(v) => void save.run({ promoEnabled: v })} disabled={save.busy} help="We never send these at night." />
              {pushNote ? <Banner text={pushNote} /> : null}
              {push.error || save.error ? <T tone="error">{push.error ?? save.error}</T> : null}
            </Card>
          )}
        </Load>
      </Section>

      <Section title="Leaderboards">
        <Load state={vis}>
          {(v) => (
            <Card>
              <Toggle label="Show my nickname on leaderboards" value={!!v.showOnLeaderboards} onChange={(x) => void visible.run(x)} disabled={visible.busy} help="Only your nickname is shown, never your real name." />
              {visible.error ? <T tone="error">{visible.error}</T> : null}
            </Card>
          )}
        </Load>
      </Section>
    </Screen>
  );
}
