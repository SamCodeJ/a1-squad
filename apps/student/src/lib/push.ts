import * as Notifications from "expo-notifications";
import { Platform } from "react-native";
import { api } from "./api";
import { kv } from "./storage";

const TOKEN_KEY = "a1.pushToken";

export type PushResult = "enabled" | "denied" | "unsupported" | "failed";

/**
 * Ask permission, get this phone's push token (FCM on Android) and tell the server.
 * Push is only ever asked for after the student chooses to switch it on, never at first launch.
 */
export async function enablePush(): Promise<PushResult> {
  if (Platform.OS === "web") return "unsupported";
  try {
    const current = await Notifications.getPermissionsAsync();
    const granted = current.granted || (await Notifications.requestPermissionsAsync()).granted;
    if (!granted) return "denied";
    const t = await Notifications.getDevicePushTokenAsync();
    const token = String(t.data);
    await api.notifications.registerDevice({ token, platform: Platform.OS });
    await kv.setItem(TOKEN_KEY, token);
    return "enabled";
  } catch {
    // no Firebase config in this build, or no network
    return "failed";
  }
}

/** Stop sending notifications to this phone (used on sign-out and when the student switches push off). */
export async function disablePush(): Promise<void> {
  const token = await kv.getItem(TOKEN_KEY);
  if (!token) return;
  try {
    await api.notifications.removeDevice(token);
  } finally {
    await kv.removeItem(TOKEN_KEY);
  }
}

/** How a tapped notification routes inside the app. The server sends a `data.screen` hint; anything else opens Home. */
export function routeFor(data: Record<string, unknown> | undefined): string {
  const screen = typeof data?.screen === "string" ? data.screen : "";
  const allowed: Record<string, string> = {
    practice: "/(app)/(tabs)/practice",
    home: "/(app)/(tabs)",
    qotd: "/(app)/qotd",
    plans: "/(app)/plans",
    rewards: "/(app)/rewards",
    assignment: "/(app)/classroom",
    challenge: "/(app)/(tabs)/groups",
  };
  return allowed[screen] ?? "/(app)/(tabs)";
}

export function configureForeground(): void {
  if (Platform.OS === "web") return;
  Notifications.setNotificationHandler({
    handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: false, shouldSetBadge: false }),
  });
}
