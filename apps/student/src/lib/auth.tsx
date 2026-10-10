import { ReactNode, createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { ApiError, Me } from "@a1/client";
import { api, onSignedOut } from "./api";
import { readJson, tokenStore, writeJson } from "./storage";

type Status = "loading" | "signedOut" | "signedIn";

interface AuthContextValue {
  status: Status;
  me: Me | null;
  /** True when the app is showing the last known profile because the network is down. */
  offline: boolean;
  /** Call after sign-in or sign-up, or after anything that changes the profile (consent, exams). */
  refresh(): Promise<Me | null>;
  signOut(): Promise<void>;
}

const Ctx = createContext<AuthContextValue | null>(null);
const ME_KEY = "a1.me";

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>("loading");
  const [me, setMe] = useState<Me | null>(null);
  const [offline, setOffline] = useState(false);

  const refresh = useCallback(async (): Promise<Me | null> => {
    const tokens = await tokenStore.get();
    if (!tokens) {
      setMe(null);
      setStatus("signedOut");
      return null;
    }
    try {
      const m = await api.auth.me();
      setMe(m);
      setOffline(false);
      setStatus("signedIn");
      void writeJson(ME_KEY, m);
      return m;
    } catch (e) {
      if (e instanceof ApiError && e.isNetwork) {
        // no signal: open with what we knew last time instead of blocking a student who is mid-revision
        const cached = await readJson<Me>(ME_KEY);
        if (cached) {
          setMe(cached);
          setOffline(true);
          setStatus("signedIn");
          return cached;
        }
      }
      setMe(null);
      setStatus("signedOut");
      return null;
    }
  }, []);

  useEffect(() => {
    void refresh();
    return onSignedOut(() => {
      setMe(null);
      setStatus("signedOut");
    });
  }, [refresh]);

  const signOut = useCallback(async () => {
    try {
      await api.auth.logout();
    } finally {
      await writeJson(ME_KEY, null);
      setMe(null);
      setStatus("signedOut");
    }
  }, []);

  const value = useMemo(() => ({ status, me, offline, refresh, signOut }), [status, me, offline, refresh, signOut]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth(): AuthContextValue {
  const v = useContext(Ctx);
  if (!v) throw new Error("useAuth must be used inside AuthProvider");
  return v;
}
