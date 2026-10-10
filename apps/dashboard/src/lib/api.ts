"use client";

import { TokenStore, Tokens, createClient } from "@a1/client";
import { API_URL } from "./config";

const KEY = "a1.dash.tokens";

export const tokenStore: TokenStore = {
  get() {
    if (typeof localStorage === "undefined") return null;
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as Tokens;
    } catch {
      return null;
    }
  },
  set(tokens) {
    if (typeof localStorage === "undefined") return;
    if (tokens) localStorage.setItem(KEY, JSON.stringify(tokens));
    else localStorage.removeItem(KEY);
  },
};

const signedOut = new Set<() => void>();
export const onSignedOut = (fn: () => void) => {
  signedOut.add(fn);
  return () => {
    signedOut.delete(fn);
  };
};

export const api = createClient({
  baseUrl: API_URL,
  tokens: tokenStore,
  device: "dashboard-web",
  onSignedOut: () => signedOut.forEach((fn) => fn()),
});
