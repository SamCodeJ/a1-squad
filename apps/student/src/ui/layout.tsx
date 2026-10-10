import { ReactNode } from "react";
import { ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, RefreshControl, ScrollView, View, ViewStyle } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { MIN_TOUCH_TARGET_DP, Theme, spacing } from "@a1/theme";
import { Async } from "../lib/hooks";
import { useTheme } from "../lib/theme";
import { Button } from "./Button";
import { T, Tone } from "./Text";

interface ScreenProps {
  children: ReactNode;
  /** Scrolls by default. Use `fixed` for screens that manage their own scrolling (the test player). */
  fixed?: boolean;
  /** Pull-to-refresh. */
  onRefresh?: () => Promise<void> | void;
  refreshing?: boolean;
  /** Content stays readable on wide web screens. */
  maxWidth?: number;
  footer?: ReactNode;
}

export function Screen({ children, fixed, onRefresh, refreshing, maxWidth = 720, footer }: ScreenProps) {
  const { theme } = useTheme();
  const insets = useSafeAreaInsets();
  const inner: ViewStyle = { width: "100%", maxWidth, alignSelf: "center", padding: spacing.lg, gap: spacing.lg };
  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: theme.background }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      {fixed ? (
        <View style={[inner, { flex: 1, paddingBottom: spacing.lg }]}>{children}</View>
      ) : (
        <ScrollView
          contentContainerStyle={{ paddingBottom: insets.bottom + spacing.xl }}
          keyboardShouldPersistTaps="handled"
          refreshControl={onRefresh ? <RefreshControl refreshing={!!refreshing} onRefresh={() => void onRefresh()} tintColor={theme.link} /> : undefined}
        >
          <View style={inner}>{children}</View>
        </ScrollView>
      )}
      {footer ? <View style={{ padding: spacing.lg, paddingBottom: insets.bottom + spacing.lg, backgroundColor: theme.background, borderTopWidth: 1, borderTopColor: theme.divider }}>{footer}</View> : null}
    </KeyboardAvoidingView>
  );
}

export function Card({ children, onPress, label, style }: { children: ReactNode; onPress?: () => void; label?: string; style?: ViewStyle }) {
  const { theme } = useTheme();
  const base: ViewStyle = { backgroundColor: theme.surface, borderRadius: 16, padding: spacing.lg, gap: spacing.sm, borderWidth: 1, borderColor: theme.divider, ...style };
  if (!onPress) return <View style={base}>{children}</View>;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={({ pressed }) => [base, { minHeight: MIN_TOUCH_TARGET_DP, opacity: pressed ? 0.85 : 1 }]}>
      {children}
    </Pressable>
  );
}

export function Row({ children, gap = spacing.md, wrap, style }: { children: ReactNode; gap?: number; wrap?: boolean; style?: ViewStyle }) {
  return <View style={{ flexDirection: "row", alignItems: "center", gap, flexWrap: wrap ? "wrap" : "nowrap", ...style }}>{children}</View>;
}

export function Spacer({ size = spacing.md }: { size?: number }) {
  return <View style={{ height: size }} />;
}

export function Section({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <View style={{ gap: spacing.sm }}>
      <Row style={{ justifyContent: "space-between" }}>
        <T variant="title">{title}</T>
        {action}
      </Row>
      {children}
    </View>
  );
}

/** A coloured pill. `kind` picks a theme fill; text always carries the meaning too. */
export function Pill({ text, fill = "surface", on = "textPrimary", icon }: { text: string; fill?: keyof Theme; on?: keyof Theme; icon?: string }) {
  const { theme, size } = useTheme();
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, backgroundColor: theme[fill], borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6, alignSelf: "flex-start", borderWidth: fill === "surface" ? 1 : 0, borderColor: theme.divider }}>
      {icon ? <T style={{ color: theme[on], fontSize: size("small") }}>{icon}</T> : null}
      <T variant="small" bold style={{ color: theme[on] }}>
        {text}
      </T>
    </View>
  );
}

export function ProgressBar({ value, max, label }: { value: number; max: number; label: string }) {
  const { theme } = useTheme();
  const pct = max <= 0 ? 0 : Math.max(0, Math.min(1, value / max));
  return (
    <View accessible accessibilityRole="progressbar" accessibilityLabel={label} accessibilityValue={{ min: 0, max, now: Math.min(value, max) }} style={{ height: 12, borderRadius: 6, backgroundColor: theme.divider, overflow: "hidden" }}>
      <View style={{ width: `${pct * 100}%`, height: "100%", backgroundColor: theme.primary }} />
    </View>
  );
}

export function Loading({ label = "Loading..." }: { label?: string }) {
  const { theme } = useTheme();
  return (
    <View accessible accessibilityLabel={label} style={{ padding: spacing.xl, alignItems: "center", gap: spacing.md }}>
      <ActivityIndicator size="large" color={theme.link} />
      <T tone="secondary">{label}</T>
    </View>
  );
}

export function ErrorView({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <Card>
      <T bold>We could not load this</T>
      <T tone="secondary">{message}</T>
      {onRetry ? <Button label="Try again" kind="secondary" onPress={onRetry} /> : null}
    </Card>
  );
}

export function Empty({ title, body, action }: { title: string; body?: string; action?: ReactNode }) {
  return (
    <Card>
      <T bold>{title}</T>
      {body ? <T tone="secondary">{body}</T> : null}
      {action}
    </Card>
  );
}

/** Shows loading, the error with retry, or the content. */
export function Load<T>({ state, children, label }: { state: Async<T>; children: (data: T) => ReactNode; label?: string }) {
  if (state.data === null && state.loading) return <Loading label={label} />;
  if (state.data === null && state.error) return <ErrorView message={state.error.message} onRetry={() => void state.reload()} />;
  if (state.data === null) return null;
  return <>{children(state.data)}</>;
}

export function Banner({ text, tone = "secondary", action }: { text: string; tone?: Tone; action?: ReactNode }) {
  const { theme } = useTheme();
  return (
    <View style={{ backgroundColor: theme.surface, borderLeftWidth: 4, borderLeftColor: theme.primary, borderRadius: 8, padding: spacing.md, gap: spacing.sm }}>
      <T tone={tone}>{text}</T>
      {action}
    </View>
  );
}
