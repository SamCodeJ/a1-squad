import { describe, expect, it } from "vitest";
import {
  AA_NORMAL_TEXT,
  MAX_SUPPORTED_FONT_SCALE,
  MIN_BODY_SIZE_SP,
  MIN_FONT_SIZE_SP,
  MIN_TOUCH_TARGET_DP,
  achievementDisplay,
  answerDisplay,
  contrastRatio,
  fontSizes,
  lineHeightFor,
  readinessDisplay,
  scaledSize,
  themes,
} from "../src";

const all = { ...answerDisplay, ...readinessDisplay };

describe("never rely on colour alone", () => {
  it("every semantic state has an icon and a text label", () => {
    for (const [name, d] of Object.entries(all)) {
      expect(d.icon, name).toBeTruthy();
      expect(d.label.trim().length, name).toBeGreaterThan(2);
    }
  });

  it("correct and wrong differ by icon AND label, not just colour", () => {
    expect(answerDisplay.correct.icon).not.toBe(answerDisplay.wrong.icon);
    expect(answerDisplay.correct.label).not.toBe(answerDisplay.wrong.label);
    expect(answerDisplay.correct.icon).toBe("check");
    expect(answerDisplay.wrong.icon).toBe("cross");
  });

  it("readiness levels are distinguishable without colour", () => {
    const icons = Object.values(readinessDisplay).map((d) => d.icon);
    const labels = Object.values(readinessDisplay).map((d) => d.label);
    expect(new Set(icons).size).toBe(3);
    expect(new Set(labels).size).toBe(3);
  });

  it("success and error colours are used ONLY for correct/wrong and ready/high-risk", () => {
    const usesSuccess = Object.entries(all).filter(([, d]) => d.fill === "success" || d.text === "successText").map(([k]) => k);
    const usesError = Object.entries(all).filter(([, d]) => d.fill === "error" || d.text === "errorText").map(([k]) => k);
    expect(usesSuccess.sort()).toEqual(["correct", "ready"]);
    expect(usesError.sort()).toEqual(["high_risk", "wrong"]);
  });

  it.each(Object.entries(themes))("%s: every state's text-on-fill and text-on-screen pairing meets AA", (_n, theme) => {
    for (const [name, d] of Object.entries(all)) {
      expect(contrastRatio(theme[d.onFill], theme[d.fill]), `${name} on fill`).toBeGreaterThanOrEqual(AA_NORMAL_TEXT);
      expect(contrastRatio(theme[d.text], theme.background), `${name} on background`).toBeGreaterThanOrEqual(AA_NORMAL_TEXT);
      expect(contrastRatio(theme[d.text], theme.surface), `${name} on surface`).toBeGreaterThanOrEqual(AA_NORMAL_TEXT);
    }
  });

  it("achievements use gold as a fill with dark text, never white", () => {
    expect(achievementDisplay.fill).toBe("accentGold");
    expect(achievementDisplay.onFill).toBe("onAccentGold");
  });
});

describe("typography and accessibility tokens", () => {
  it("no font is smaller than the minimum; body is at least 16sp", () => {
    for (const size of Object.values(fontSizes)) expect(size).toBeGreaterThanOrEqual(MIN_FONT_SIZE_SP);
    expect(fontSizes.body).toBeGreaterThanOrEqual(MIN_BODY_SIZE_SP);
  });

  it("sizes increase monotonically", () => {
    const sizes = Object.values(fontSizes);
    expect([...sizes].sort((a, b) => a - b)).toEqual(sizes);
  });

  it("scales with Android font scale and caps at the supported maximum", () => {
    expect(scaledSize("body", 1)).toBe(16);
    expect(scaledSize("body", 1.3)).toBe(20.8);
    expect(scaledSize("body", 5)).toBe(16 * MAX_SUPPORTED_FONT_SCALE);
    expect(scaledSize("body", 0.5)).toBe(16); // never shrinks below the token
  });

  it("body line height is comfortable (>= 1.4) at every scale", () => {
    for (const scale of [1, 1.15, 1.5, 2]) {
      expect(lineHeightFor("body", scale) / scaledSize("body", scale)).toBeGreaterThanOrEqual(1.4);
    }
  });

  it("touch targets are at least 48dp", () => {
    expect(MIN_TOUCH_TARGET_DP).toBeGreaterThanOrEqual(48);
  });
});
