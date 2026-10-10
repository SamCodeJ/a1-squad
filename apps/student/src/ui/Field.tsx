import { TextInputProps, TextInput, View, Pressable } from "react-native";
import { MIN_TOUCH_TARGET_DP, spacing } from "@a1/theme";
import { MAX_FONT_MULTIPLIER, useTheme } from "../lib/theme";
import { T } from "./Text";

interface FieldProps extends Omit<TextInputProps, "style"> {
  label: string;
  help?: string;
  error?: string | null;
}

/** A labelled input. The label is always visible (not a placeholder) so it stays readable when typing. */
export function Field({ label, help, error, ...rest }: FieldProps) {
  const { theme, size } = useTheme();
  return (
    <View style={{ gap: 6 }}>
      <T bold>{label}</T>
      <TextInput
        accessibilityLabel={label}
        placeholderTextColor={theme.textSecondary}
        maxFontSizeMultiplier={MAX_FONT_MULTIPLIER}
        {...rest}
        style={{
          minHeight: MIN_TOUCH_TARGET_DP + 4,
          borderWidth: 2,
          borderColor: error ? theme.errorText : theme.border,
          borderRadius: 12,
          paddingHorizontal: spacing.md,
          paddingVertical: 10,
          color: theme.textPrimary,
          backgroundColor: theme.background,
          fontSize: size("body"),
        }}
      />
      {error ? (
        <T variant="small" tone="error">
          {error}
        </T>
      ) : help ? (
        <T variant="small" tone="secondary">
          {help}
        </T>
      ) : null}
    </View>
  );
}

/** An on/off setting. The state is spoken and also written out ("On" / "Off"), never colour alone. */
export function Toggle({ label, value, onChange, help, disabled }: { label: string; value: boolean; onChange: (v: boolean) => void; help?: string; disabled?: boolean }) {
  const { theme } = useTheme();
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityState={{ checked: value, disabled: !!disabled }}
      disabled={disabled}
      onPress={() => onChange(!value)}
      style={{ minHeight: MIN_TOUCH_TARGET_DP, flexDirection: "row", alignItems: "center", gap: spacing.md, opacity: disabled ? 0.55 : 1 }}
    >
      <View style={{ flex: 1, gap: 2 }}>
        <T bold>{label}</T>
        {help ? (
          <T variant="small" tone="secondary">
            {help}
          </T>
        ) : null}
      </View>
      <View
        style={{
          minWidth: 64,
          minHeight: 40,
          paddingHorizontal: 12,
          borderRadius: 999,
          borderWidth: 2,
          borderColor: value ? theme.primary : theme.border,
          backgroundColor: value ? theme.primary : theme.background,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <T bold tone={value ? "onPrimary" : "primary"}>
          {value ? "On" : "Off"}
        </T>
      </View>
    </Pressable>
  );
}

/** A choice chip: selected state is shown with a tick AND a filled background. */
export function Chip({ label, selected, onPress }: { label: string; selected: boolean; onPress: () => void }) {
  const { theme } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      accessibilityLabel={label}
      onPress={onPress}
      style={{
        minHeight: MIN_TOUCH_TARGET_DP,
        paddingHorizontal: 16,
        paddingVertical: 8,
        borderRadius: 999,
        borderWidth: 2,
        borderColor: selected ? theme.primary : theme.border,
        backgroundColor: selected ? theme.primary : theme.background,
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
      }}
    >
      {selected ? <T tone="onPrimary">✓</T> : null}
      <T bold tone={selected ? "onPrimary" : "primary"}>
        {label}
      </T>
    </Pressable>
  );
}
