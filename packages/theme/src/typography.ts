/**
 * Accessibility tokens: readable sizes, comfortable line height, big touch
 * targets, and behaviour under Android font scaling (Settings > Display > Font size).
 * Sizes are in sp (scalable pixels): never convert to fixed px in a component.
 */

export const fontSizes = {
  caption: 13,
  small: 14,
  body: 16,
  bodyLarge: 18,
  title: 22,
  headline: 28,
  display: 36,
} as const;

export type FontSizeToken = keyof typeof fontSizes;

/** No text anywhere may be smaller than this (sp). */
export const MIN_FONT_SIZE_SP = 13;
/** Body copy and question text must be at least this (sp). */
export const MIN_BODY_SIZE_SP = 16;

export const lineHeightRatio = { body: 1.5, heading: 1.25 } as const;

/** Minimum tap target (dp), per Android accessibility guidance. */
export const MIN_TOUCH_TARGET_DP = 48;

/**
 * Layouts must still work (no clipped text, no overlapping controls) up to this
 * system font scale. Android's largest setting is about 2.0 on recent versions.
 */
export const MAX_SUPPORTED_FONT_SCALE = 2;

export const spacing = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 } as const;

export function scaledSize(token: FontSizeToken, fontScale: number): number {
  const scale = Math.min(Math.max(fontScale, 1), MAX_SUPPORTED_FONT_SCALE);
  return Math.round(fontSizes[token] * scale * 10) / 10;
}

export function lineHeightFor(token: FontSizeToken, fontScale = 1): number {
  const ratio = token === "title" || token === "headline" || token === "display" ? lineHeightRatio.heading : lineHeightRatio.body;
  return Math.round(scaledSize(token, fontScale) * ratio * 10) / 10;
}
