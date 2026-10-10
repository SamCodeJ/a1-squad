import { ReactNode } from "react";
import { Text as RNText, TextProps, TextStyle } from "react-native";
import { Theme, fontSizes } from "@a1/theme";
import { MAX_FONT_MULTIPLIER, useTheme } from "../lib/theme";

export type Tone = "primary" | "secondary" | "link" | "error" | "success" | "onPrimary" | "onGold" | "onEnergy";

export const TONE: Record<Tone, keyof Theme> = {
  primary: "textPrimary",
  secondary: "textSecondary",
  link: "link",
  error: "errorText",
  success: "successText",
  onPrimary: "onPrimary",
  onGold: "onAccentGold",
  onEnergy: "onEnergy",
};

export interface TProps extends Omit<TextProps, "style"> {
  variant?: keyof typeof fontSizes;
  tone?: Tone;
  bold?: boolean;
  center?: boolean;
  style?: TextStyle;
  children?: ReactNode;
}

/**
 * The only text component in the app. Sizes are in sp and scale with Android's font size
 * setting up to MAX_FONT_MULTIPLIER (2x); the student's own text size choice is applied on top.
 * Nothing is smaller than 13 sp and body text is 16 sp or more (see @a1/theme typography).
 */
export function T({ variant = "body", tone = "primary", bold, center, style, children, ...rest }: TProps) {
  const { theme, size, lineHeight } = useTheme();
  const heading = variant === "title" || variant === "headline" || variant === "display";
  return (
    <RNText
      maxFontSizeMultiplier={MAX_FONT_MULTIPLIER}
      {...rest}
      accessibilityRole={rest.accessibilityRole ?? (heading ? "header" : undefined)}
      style={{
        color: theme[TONE[tone]],
        fontSize: size(variant),
        lineHeight: lineHeight(variant),
        fontWeight: bold || heading ? "700" : "400",
        textAlign: center ? "center" : undefined,
        ...style,
      }}
    >
      {children}
    </RNText>
  );
}
