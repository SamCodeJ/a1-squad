import AsyncStorage from "@react-native-async-storage/async-storage";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";
import type { KeyValueStore, TokenStore, Tokens } from "@a1/client";

const TOKEN_KEY = "a1.tokens";

/**
 * Sign-in tokens live in the phone's secure storage (Android Keystore).
 * On the web build there is no such thing, so they go in localStorage; the web
 * app therefore keeps the access token short-lived (the API default is 15 minutes).
 */
export const tokenStore: TokenStore = {
  async get(): Promise<Tokens | null> {
    const raw = Platform.OS === "web" ? globalThis.localStorage?.getItem(TOKEN_KEY) ?? null : await SecureStore.getItemAsync(TOKEN_KEY);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as Tokens;
    } catch {
      return null;
    }
  },
  async set(tokens: Tokens | null) {
    if (Platform.OS === "web") {
      if (tokens) globalThis.localStorage?.setItem(TOKEN_KEY, JSON.stringify(tokens));
      else globalThis.localStorage?.removeItem(TOKEN_KEY);
      return;
    }
    if (tokens) await SecureStore.setItemAsync(TOKEN_KEY, JSON.stringify(tokens));
    else await SecureStore.deleteItemAsync(TOKEN_KEY);
  },
};

/** Non-secret local data: the autosave queue, preferences, the last known profile. */
export const kv: KeyValueStore = AsyncStorage;

export async function readJson<T>(key: string): Promise<T | null> {
  const raw = await kv.getItem(key);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export async function writeJson(key: string, value: unknown): Promise<void> {
  await kv.setItem(key, JSON.stringify(value));
}
