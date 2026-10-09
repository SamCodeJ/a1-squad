import { describe, expect, it } from "vitest";
import {
  AA_LARGE_TEXT_OR_ICON,
  AA_NORMAL_TEXT,
  Theme,
  buildCss,
  contrastRatio,
  cssVarName,
  darkTheme,
  lightTheme,
  palette,
  shareCardTheme,
  themes,
} from "../src";

describe("documented contrast ratios from the brand brief", () => {
  const documented: [string, string, string, number][] = [
    ["white on primary", palette.background, palette.primary, 12.7],
    ["text-primary on white", palette.textPrimary, palette.background, 17.7],
    ["text-primary on accent-gold", palette.textPrimary, palette.accentGold, 9.9],
    ["primary on accent-gold", palette.primary, palette.accentGold, 7.0],
    ["white on energy", palette.background, palette.energy, 4.6],
    ["white on success", palette.background, palette.success, 5.0],
    ["white on error", palette.background, palette.error, 5.6],
    ["accent-gold on dark-background", palette.accentGold, palette.darkBackground, 9.9],
  ];
  it.each(documented)("%s", (_name, fg, bg, expected) => {
    expect(contrastRatio(fg, bg)).toBeCloseTo(expected, 0);
    expect(contrastRatio(fg, bg)).toBeGreaterThanOrEqual(AA_NORMAL_TEXT);
  });
});

/** Every text-on-fill pairing a screen is allowed to use. */
function normalTextPairs(t: Theme): [string, string, string][] {
  return [
    ["onPrimary/primary", t.onPrimary, t.primary],
    ["onAccentGold/accentGold", t.onAccentGold, t.accentGold],
    ["onEnergy/energy", t.onEnergy, t.energy],
    ["onSuccess/success", t.onSuccess, t.success],
    ["onError/error", t.onError, t.error],
    ["textPrimary/background", t.textPrimary, t.background],
    ["textPrimary/surface", t.textPrimary, t.surface],
    ["textSecondary/background", t.textSecondary, t.background],
    ["textSecondary/surface", t.textSecondary, t.surface],
    ["link/background", t.link, t.background],
    ["link/surface", t.link, t.surface],
    ["successText/background", t.successText, t.background],
    ["successText/surface", t.successText, t.surface],
    ["errorText/background", t.errorText, t.background],
    ["errorText/surface", t.errorText, t.surface],
    ["accentGold text on background (large only handled below)", t.textPrimary, t.background],
  ];
}

describe.each(Object.entries(themes))("%s theme", (_name, theme) => {
  it.each(normalTextPairs(theme))("%s meets AA normal text (4.5:1)", (_p, fg, bg) => {
    expect(contrastRatio(fg, bg)).toBeGreaterThanOrEqual(AA_NORMAL_TEXT);
  });

  it("control borders meet 3:1 against background and surface", () => {
    expect(contrastRatio(theme.border, theme.background)).toBeGreaterThanOrEqual(AA_LARGE_TEXT_OR_ICON);
    expect(contrastRatio(theme.border, theme.surface)).toBeGreaterThanOrEqual(AA_LARGE_TEXT_OR_ICON);
  });

  it("filled controls are visible against the screen (3:1 for UI components)", () => {
    for (const fill of [theme.primary, theme.energy, theme.success, theme.error]) {
      expect(contrastRatio(fill, theme.background)).toBeGreaterThanOrEqual(AA_LARGE_TEXT_OR_ICON);
    }
  });

  it("achievement gold is always usable as a FILL with dark text, and on primary/dark screens", () => {
    // Gold badge/pill with dark text: 9.9:1 (checked in normalTextPairs).
    // Gold glyphs on the indigo brand colour (headers, share cards):
    expect(contrastRatio(palette.accentGold, palette.primary)).toBeGreaterThanOrEqual(AA_LARGE_TEXT_OR_ICON);
  });

  it("NEVER puts white text on accent-gold", () => {
    expect(theme.onAccentGold.toUpperCase()).not.toBe("#FFFFFF");
    expect(contrastRatio("#FFFFFF", theme.accentGold)).toBeLessThan(AA_NORMAL_TEXT);
  });

  it("success and error are not the same colour as anything decorative", () => {
    expect(theme.success).not.toBe(theme.primary);
    expect(theme.error).not.toBe(theme.energy);
    expect(theme.success).not.toBe(theme.error);
  });
});

describe("gold placement rule", () => {
  it("dark mode: gold glyphs on the screen/cards are readable", () => {
    expect(contrastRatio(darkTheme.accentGold, darkTheme.background)).toBeGreaterThanOrEqual(AA_NORMAL_TEXT);
    expect(contrastRatio(darkTheme.accentGold, darkTheme.surface)).toBeGreaterThanOrEqual(AA_NORMAL_TEXT);
  });
  it("light mode: bare gold text/icons on white or surface FAIL 3:1, so gold must be a fill (dark text on it) or sit on primary", () => {
    // This test pins the design rule: if someone changes the palette so this
    // starts passing, the rule in tokens.ts can be relaxed deliberately.
    expect(contrastRatio(lightTheme.accentGold, lightTheme.background)).toBeLessThan(AA_LARGE_TEXT_OR_ICON);
    expect(contrastRatio(lightTheme.accentGold, lightTheme.surface)).toBeLessThan(AA_LARGE_TEXT_OR_ICON);
  });
});

describe("mode specifics", () => {
  it("light mode: screens are white, cards are surface", () => {
    expect(lightTheme.background).toBe("#FFFFFF");
    expect(lightTheme.surface).toBe("#F5F6FA");
  });
  it("dark mode: dark-background screens, white main text, gold kept for achievements", () => {
    expect(darkTheme.background).toBe(palette.darkBackground);
    expect(darkTheme.textPrimary).toBe("#FFFFFF");
    expect(darkTheme.accentGold).toBe(palette.accentGold);
  });
  it("dark surface is lighter than the dark background but still dark", () => {
    const l = (hex: string) => contrastRatio(hex, "#000000");
    expect(l(darkTheme.surface)).toBeGreaterThan(l(darkTheme.background));
  });
});

describe("share cards", () => {
  it("primary background, gold highlight, white text, all readable", () => {
    expect(shareCardTheme.background).toBe(palette.primary);
    expect(shareCardTheme.highlight).toBe(palette.accentGold);
    expect(shareCardTheme.text).toBe("#FFFFFF");
    expect(contrastRatio(shareCardTheme.text, shareCardTheme.background)).toBeGreaterThanOrEqual(AA_NORMAL_TEXT);
    // gold highlight on primary background (large text / icons)
    expect(contrastRatio(shareCardTheme.highlight, shareCardTheme.background)).toBeGreaterThanOrEqual(
      AA_LARGE_TEXT_OR_ICON,
    );
  });
});

describe("generated CSS", () => {
  const css = buildCss();
  it("contains a variable for every token in both modes", () => {
    for (const key of Object.keys(lightTheme)) {
      expect(css).toContain(`${cssVarName(key)}: ${(lightTheme as unknown as Record<string, string>)[key]};`);
      expect(css).toContain(`${cssVarName(key)}: ${(darkTheme as unknown as Record<string, string>)[key]};`);
    }
  });
  it("uses kebab-case names", () => {
    expect(cssVarName("onAccentGold")).toBe("--a1-on-accent-gold");
  });
});
