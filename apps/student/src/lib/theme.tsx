import { ReactNode, createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { useColorScheme } from "react-native";
import { MAX_SUPPORTED_FONT_SCALE, Theme, ThemeName, fontSizes, lineHeightRatio, themes } from "@a1/theme";
import { readJson, writeJson } from "./storage";

export type ThemePreference = "system" | "light" | "dark";
/** Extra text size the student can choose on top of Android's own font size setting. */
export type TextSize = "normal" | "large" | "larger";
export const TEXT_SIZE_FACTOR: Record<TextSize, number> = { normal: 1, large: 1.15, larger: 1.3 };

interface Prefs {
  theme: ThemePreference;
  textSize: TextSize;
}

interface ThemeContextValue {
  theme: Theme;
  name: ThemeName;
  prefs: Prefs;
  setTheme(p: ThemePreference): void;
  setTextSize(s: TextSize): void;
  /** Font size in sp for a token, with the student's own size choice applied. System font scaling is applied by React Native itself. */
  size(token: keyof typeof fontSizes): number;
  lineHeight(token: keyof typeof fontSizes): number;
}

const Ctx = createContext<ThemeContextValue | null>(null);
const PREFS_KEY = "a1.prefs";

export function ThemeProvider({ children }: { children: ReactNode }) {
  const system = useColorScheme();
  const [prefs, setPrefs] = useState<Prefs>({ theme: "system", textSize: "normal" });

  useEffect(() => {
    void readJson<Prefs>(PREFS_KEY).then((p) => p && setPrefs({ theme: p.theme ?? "system", textSize: p.textSize ?? "normal" }));
  }, []);

  const update = useCallback((next: Prefs) => {
    setPrefs(next);
    void writeJson(PREFS_KEY, next);
  }, []);

  const value = useMemo<ThemeContextValue>(() => {
    const name: ThemeName = prefs.theme === "system" ? (system === "dark" ? "dark" : "light") : prefs.theme;
    const factor = TEXT_SIZE_FACTOR[prefs.textSize];
    const size = (token: keyof typeof fontSizes) => Math.round(fontSizes[token] * factor * 10) / 10;
    return {
      theme: themes[name],
      name,
      prefs,
      setTheme: (p) => update({ ...prefs, theme: p }),
      setTextSize: (s) => update({ ...prefs, textSize: s }),
      size,
      lineHeight: (token) => Math.round(size(token) * (token === "title" || token === "headline" || token === "display" ? lineHeightRatio.heading : lineHeightRatio.body) * 10) / 10,
    };
  }, [prefs, system, update]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useTheme(): ThemeContextValue {
  const v = useContext(Ctx);
  if (!v) throw new Error("useTheme must be used inside ThemeProvider");
  return v;
}

/** Layouts are built to hold up to this system font scale; text is never allowed to grow past it. */
export const MAX_FONT_MULTIPLIER = MAX_SUPPORTED_FONT_SCALE;
