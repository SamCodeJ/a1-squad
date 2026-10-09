/**
 * A1 Squad "Royal Gold" design tokens.
 *
 * RULE: this is the ONLY file in the whole codebase that contains colour hex
 * values. Screens, components and dashboards must read colours from a theme
 * object (or the generated CSS variables) and never hard-code a value.
 *
 * Colour rules (enforced by test/contrast.test.ts and test/no-hardcoded-colours.test.ts):
 *  - Never white text on accent-gold: use `onAccentGold` (text-primary) or primary.
 *  - accent-gold is for achievement only (XP, badges, ranks, streak counts).
 *  - In LIGHT mode gold on white is only 1.8:1, so never draw a bare gold
 *    icon/number on a white or surface background. Use gold as a FILLED badge
 *    with `onAccentGold` text/icon (9.9:1), or place gold on `primary`.
 *    In DARK mode gold glyphs directly on the screen are fine (9.9:1).
 *  - success / error are reserved for correct/wrong and ready/at-risk meanings.
 *  - Never rely on colour alone: pair with an icon and a text label.
 */

/** The brand palette exactly as specified by the product owner. */
export const palette = {
  primary: "#1E2A78",
  accentGold: "#F5B700",
  energy: "#D9381E",
  success: "#16804A",
  error: "#C62828",
  textPrimary: "#111827",
  textSecondary: "#4B5563",
  background: "#FFFFFF",
  surface: "#F5F6FA",
  darkBackground: "#0F1535",
} as const;

export interface Theme {
  /** Brand fill: headers, main buttons, navigation, logo. */
  primary: string;
  onPrimary: string;
  /** Links and brand-coloured text/icons placed on `background` or `surface`. */
  link: string;

  /** Achievement only: XP, badges, ranks, streak counts, "A1" highlights. */
  accentGold: string;
  /** Text/icons placed on accent-gold. NEVER white. */
  onAccentGold: string;

  /** Streak flame, challenges, "Battle" / "Play now" buttons. */
  energy: string;
  onEnergy: string;

  /** Correct / improvement / "Ready" - as a FILL. */
  success: string;
  onSuccess: string;
  /** Correct / "Ready" as TEXT or ICON on background/surface. */
  successText: string;

  /** Wrong / "High risk" - as a FILL. */
  error: string;
  onError: string;
  /** Wrong / "High risk" as TEXT or ICON on background/surface. */
  errorText: string;

  textPrimary: string;
  textSecondary: string;

  background: string;
  surface: string;
  /** Border of interactive controls (inputs, outlined buttons): needs 3:1. */
  border: string;
  /** Decorative separators only - never the sole indicator of a control. */
  divider: string;
}

export const lightTheme: Theme = {
  primary: palette.primary,
  onPrimary: palette.background,
  link: palette.primary,

  accentGold: palette.accentGold,
  onAccentGold: palette.textPrimary,

  energy: palette.energy,
  onEnergy: palette.background,

  success: palette.success,
  onSuccess: palette.background,
  successText: palette.success,

  error: palette.error,
  onError: palette.background,
  errorText: palette.error,

  textPrimary: palette.textPrimary,
  textSecondary: palette.textSecondary,

  background: palette.background,
  surface: palette.surface,
  border: "#6B7280",
  divider: "#E5E7EB",
};

/**
 * Dark mode: dark-background screens, a slightly lighter indigo for cards,
 * white main text, gold kept for achievements. Shades below that are not in
 * the brand palette are DERIVED and each pairing is contrast-tested.
 */
export const darkTheme: Theme = {
  // Brand indigo is too dark to read on dark-background, so the interactive
  // brand colour becomes a light tint of the same hue with dark text on it.
  primary: "#B4BEFF",
  onPrimary: palette.darkBackground,
  link: "#B4BEFF",

  accentGold: palette.accentGold,
  onAccentGold: palette.textPrimary,

  energy: palette.energy,
  onEnergy: palette.background,

  success: palette.success,
  onSuccess: palette.background,
  successText: "#4ADE80",

  error: palette.error,
  onError: palette.background,
  errorText: "#FF8A80",

  textPrimary: palette.background,
  textSecondary: "#B6BEE0",

  background: palette.darkBackground,
  surface: "#1A2358",
  border: "#8D97CC",
  divider: "#2B3675",
};

export const themes = { light: lightTheme, dark: darkTheme } as const;
export type ThemeName = keyof typeof themes;

/** Share cards are always brand-coloured regardless of light/dark mode. */
export const shareCardTheme = {
  background: palette.primary,
  highlight: palette.accentGold,
  text: palette.background,
} as const;
