"use client";

import { Me } from "@a1/client";
import { ReactNode, createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { api, onSignedOut } from "./api";

export type RoleName = "student" | "parent" | "teacher" | "school_admin" | "content_reviewer" | "platform_admin" | "reseller";

interface AuthValue {
  status: "loading" | "signedOut" | "signedIn";
  me: Me | null;
  refresh(): Promise<Me | null>;
  signOut(): Promise<void>;
  has(role: RoleName): boolean;
  schoolId(): string | null;
}

const Ctx = createContext<AuthValue | null>(null);

export function homeFor(me: Me): string {
  const roles = new Set(me.roles.map((r) => r.role));
  if (roles.has("platform_admin") || roles.has("content_reviewer")) return "/admin";
  if (roles.has("school_admin")) return "/school";
  if (roles.has("teacher")) return "/teacher";
  if (roles.has("parent")) return "/parent";
  if (roles.has("reseller")) return "/reseller";
  return "/";
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AuthValue["status"]>("loading");
  const [me, setMe] = useState<Me | null>(null);

  const refresh = useCallback(async () => {
    const tokens = await api.http.tokens();
    if (!tokens) {
      setMe(null);
      setStatus("signedOut");
      return null;
    }
    try {
      const m = await api.auth.me();
      setMe(m);
      setStatus("signedIn");
      return m;
    } catch {
      setMe(null);
      setStatus("signedOut");
      return null;
    }
  }, []);

  useEffect(() => {
    void refresh();
    const off = onSignedOut(() => {
      setMe(null);
      setStatus("signedOut");
    });
    return () => {
      off();
    };
  }, [refresh]);

  const signOut = useCallback(async () => {
    try {
      await api.auth.logout();
    } finally {
      setMe(null);
      setStatus("signedOut");
    }
  }, []);

  const value = useMemo<AuthValue>(
    () => ({
      status,
      me,
      refresh,
      signOut,
      has: (role) => !!me?.roles.some((r) => r.role === role),
      schoolId: () => me?.roles.find((r) => r.schoolId)?.schoolId ?? null,
    }),
    [status, me, refresh, signOut],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth(): AuthValue {
  const v = useContext(Ctx);
  if (!v) throw new Error("useAuth must be used inside AuthProvider");
  return v;
}
