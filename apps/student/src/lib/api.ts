import { Platform } from "react-native";
import { createClient } from "@a1/client";
import { API_URL } from "./config";
import { tokenStore } from "./storage";

const signedOutListeners = new Set<() => void>();

/** The screens subscribe so a dead session sends the student back to sign-in. */
export function onSignedOut(fn: () => void): () => void {
  signedOutListeners.add(fn);
  return () => signedOutListeners.delete(fn);
}

export const api = createClient({
  baseUrl: API_URL,
  tokens: tokenStore,
  device: `${Platform.OS}-app`,
  onSignedOut: () => signedOutListeners.forEach((fn) => fn()),
});
