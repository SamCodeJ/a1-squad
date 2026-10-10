import { View } from "react-native";
import { AnswerState, IconName, ReadinessLevel, SemanticDisplay, answerDisplay, readinessDisplay } from "@a1/theme";
import { useTheme } from "../lib/theme";
import { T } from "./Text";

/** Text glyphs, so no icon font has to ship with the app. */
export const GLYPH: Record<IconName, string> = {
  check: "✓",
  cross: "✗",
  dash: "–",
  flag: "⚑",
  "check-circle": "✓",
  alert: "!",
  warning: "⚠",
};

/** Colour + icon + words, always together (never colour alone). */
export function StateBadge({ display }: { display: SemanticDisplay }) {
  const { theme } = useTheme();
  return (
    <View
      accessible
      accessibilityLabel={display.label}
      style={{ flexDirection: "row", alignItems: "center", gap: 6, backgroundColor: theme[display.fill], borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6, alignSelf: "flex-start", borderWidth: display.fill === "surface" ? 1 : 0, borderColor: theme.divider }}
    >
      <T bold style={{ color: theme[display.onFill] }}>
        {GLYPH[display.icon]}
      </T>
      <T variant="small" bold style={{ color: theme[display.onFill] }}>
        {display.label}
      </T>
    </View>
  );
}

export const AnswerBadge = ({ state }: { state: AnswerState }) => <StateBadge display={answerDisplay[state]} />;
export const ReadinessBadge = ({ level }: { level: ReadinessLevel }) => <StateBadge display={readinessDisplay[level]} />;
