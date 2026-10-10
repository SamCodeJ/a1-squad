import * as Linking from "expo-linking";
import { Platform, Share } from "react-native";

/** Open a web page (payment page, privacy policy) in the browser. */
export async function openLink(url: string): Promise<void> {
  if (Platform.OS === "web") {
    globalThis.open?.(url, "_blank", "noopener");
    return;
  }
  await Linking.openURL(url);
}

/** Open the system share sheet with text (WhatsApp, Instagram, TikTok and others appear there). Nothing is ever posted for the student. */
export async function shareText(message: string, url?: string): Promise<void> {
  const text = url ? `${message}\n${url}` : message;
  if (Platform.OS === "web" && typeof navigator !== "undefined" && "share" in navigator) {
    await navigator.share({ text, url }).catch(() => undefined);
    return;
  }
  await Share.share({ message: text });
}
