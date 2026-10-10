import { ActivityIndicator, Pressable, View } from "react-native";
import { MIN_TOUCH_TARGET_DP, Theme } from "@a1/theme";
import { useTheme } from "../lib/theme";
import { T, Tone } from "./Text";

export type ButtonKind = "primary" | "secondary" | "energy" | "ghost";

interface Colours {
  fill: keyof Theme | null;
  text: Tone;
  border: keyof Theme | null;
}

const KINDS: Record<ButtonKind, Colours> = {
  primary: { fill: "primary", text: "onPrimary", border: null },
  energy: { fill: "energy", text: "onEnergy", border: null },
  secondary: { fill: null, text: "link", border: "border" },
  ghost: { fill: null, text: "link", border: null },
};

export interface ButtonProps {
  label: string;
  onPress: () => void;
  kind?: ButtonKind;
  busy?: boolean;
  disabled?: boolean;
  /** Spoken label when it should say more than the visible text. */
  hint?: string;
  small?: boolean;
}

/** At least 48 dp tall (Android accessibility minimum), with a visible text label: never colour alone. */
export function Button({ label, onPress, kind = "primary", busy, disabled, hint, small }: ButtonProps) {
  const { theme } = useTheme();
  const c = KINDS[kind];
  const off = disabled || busy;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      accessibilityState={{ disabled: !!off, busy: !!busy }}
      disabled={off}
      onPress={onPress}
      style={({ pressed }) => ({
        minHeight: small ? 44 : MIN_TOUCH_TARGET_DP + 4,
        minWidth: MIN_TOUCH_TARGET_DP,
        paddingHorizontal: small ? 14 : 20,
        paddingVertical: 10,
        borderRadius: 12,
        alignItems: "center",
        justifyContent: "center",
        flexDirection: "row",
        gap: 8,
        backgroundColor: c.fill ? theme[c.fill] : "transparent",
        borderWidth: c.border ? 2 : 0,
        borderColor: c.border ? theme[c.border] : "transparent",
        opacity: off ? 0.55 : pressed ? 0.85 : 1,
      })}
    >
      {busy ? <ActivityIndicator color={theme[c.fill ? ((c.text === "onPrimary" ? "onPrimary" : "onEnergy") as keyof Theme) : "link"]} /> : null}
      <View style={{ flexShrink: 1 }}>
        <T bold tone={c.text} center>
          {label}
        </T>
      </View>
    </Pressable>
  );
}
