import { useRouter } from "expo-router";
import { View } from "react-native";
import { WEB_URL } from "../../lib/config";
import { useTheme } from "../../lib/theme";
import { Button, Pill, Screen, T } from "../../ui";
import { openLink } from "../../lib/links";

export default function Welcome() {
  const router = useRouter();
  const { theme } = useTheme();
  return (
    <Screen>
      <View style={{ backgroundColor: theme.primary, borderRadius: 20, padding: 24, gap: 12, marginTop: 24 }}>
        <Pill text="A1" fill="accentGold" on="onAccentGold" />
        <T variant="display" tone="onPrimary">
          A1 Squad
        </T>
        <T variant="bodyLarge" tone="onPrimary">
          Practise like the real exam. Know where you stand. Get that A1.
        </T>
      </View>
      <T variant="bodyLarge">UTME, WASSCE, NECO and Post-UTME practice with real exam timing, clear explanations and a predicted score.</T>
      <Button label="Create account" onPress={() => router.push("/(auth)/signup")} />
      <Button label="I already have an account" kind="secondary" onPress={() => router.push("/(auth)/login")} />
      <T variant="small" tone="secondary" center>
        By continuing you agree to our{" "}
        <T variant="small" tone="link" onPress={() => void openLink(`${WEB_URL}/terms`)}>
          Terms
        </T>{" "}
        and{" "}
        <T variant="small" tone="link" onPress={() => void openLink(`${WEB_URL}/privacy`)}>
          Privacy Policy
        </T>
        .
      </T>
    </Screen>
  );
}
