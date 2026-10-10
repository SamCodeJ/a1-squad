import * as Notifications from "expo-notifications";
import { Stack, useRouter } from "expo-router";
import { useEffect } from "react";
import { Platform } from "react-native";
import { ExamProvider } from "../../lib/exams";
import { configureForeground, routeFor } from "../../lib/push";
import { useTheme } from "../../lib/theme";

/** Everything behind sign-in. The tab screens hide this header and draw their own. */
export default function AppLayout() {
  const { theme } = useTheme();
  const router = useRouter();

  useEffect(() => {
    if (Platform.OS === "web") return;
    configureForeground();
    const sub = Notifications.addNotificationResponseReceivedListener((r) => {
      const data = r.notification.request.content.data as Record<string, unknown> | undefined;
      router.push(routeFor(data) as never);
    });
    return () => sub.remove();
  }, [router]);

  return (
    <ExamProvider>
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: theme.primary },
          headerTintColor: theme.onPrimary,
          headerTitleStyle: { fontWeight: "700" },
          contentStyle: { backgroundColor: theme.background },
        }}
      >
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen name="onboarding" options={{ title: "Set up", headerBackVisible: false }} />
        <Stack.Screen name="test/new" options={{ title: "Start a test" }} />
        <Stack.Screen name="test/[id]" options={{ title: "Test", headerShown: false, gestureEnabled: false }} />
        <Stack.Screen name="result/[id]" options={{ title: "Your result", headerBackVisible: false }} />
        <Stack.Screen name="plans" options={{ title: "Plans" }} />
        <Stack.Screen name="pay" options={{ title: "Payment" }} />
        <Stack.Screen name="receipt" options={{ title: "Receipt" }} />
        <Stack.Screen name="payments" options={{ title: "My payments" }} />
        <Stack.Screen name="voucher" options={{ title: "Voucher" }} />
        <Stack.Screen name="qotd" options={{ title: "Question of the day" }} />
        <Stack.Screen name="rewards" options={{ title: "Rewards" }} />
        <Stack.Screen name="prediction" options={{ title: "Score prediction" }} />
        <Stack.Screen name="readiness" options={{ title: "Readiness" }} />
        <Stack.Screen name="target" options={{ title: "My target" }} />
        <Stack.Screen name="mistakes" options={{ title: "Mistake notebook" }} />
        <Stack.Screen name="real-result" options={{ title: "My real result" }} />
        <Stack.Screen name="share" options={{ title: "Share" }} />
        <Stack.Screen name="referrals" options={{ title: "Invite friends" }} />
        <Stack.Screen name="leaderboards" options={{ title: "Leaderboards" }} />
        <Stack.Screen name="group/[type]/[id]" options={{ title: "Group" }} />
        <Stack.Screen name="consent" options={{ title: "Ask a parent" }} />
        <Stack.Screen name="classroom" options={{ title: "Class work" }} />
        <Stack.Screen name="notifications" options={{ title: "Messages" }} />
        <Stack.Screen name="settings" options={{ title: "Settings" }} />
        <Stack.Screen name="privacy" options={{ title: "Your data" }} />
      </Stack>
    </ExamProvider>
  );
}
