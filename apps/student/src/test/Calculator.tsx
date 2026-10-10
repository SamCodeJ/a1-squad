import { useState } from "react";
import { Modal, Pressable, View } from "react-native";
import { MIN_TOUCH_TARGET_DP } from "@a1/theme";
import { useTheme } from "../lib/theme";
import { Button, T } from "../ui";
import { evaluate, formatResult } from "./calcEngine";

const KEYS: string[][] = [
  ["(", ")", "%", "C"],
  ["7", "8", "9", "÷"],
  ["4", "5", "6", "×"],
  ["1", "2", "3", "−"],
  ["0", ".", "=", "+"],
  ["sqrt(", "^", "⌫", ""],
];

/** On-screen calculator for papers that allow one. Never evaluates code: see calculator.ts. */
export function Calculator({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const { theme } = useTheme();
  const [expr, setExpr] = useState("");
  const [shown, setShown] = useState("0");

  const press = (k: string) => {
    if (k === "") return;
    if (k === "C") {
      setExpr("");
      setShown("0");
      return;
    }
    if (k === "⌫") {
      const next = expr.endsWith("sqrt(") ? expr.slice(0, -5) : expr.slice(0, -1);
      setExpr(next);
      setShown(next || "0");
      return;
    }
    if (k === "=") {
      const r = evaluate(expr);
      if (r === null) {
        setShown("Error");
        setExpr("");
      } else {
        const text = formatResult(r);
        setShown(text);
        setExpr(text);
      }
      return;
    }
    const next = expr + k;
    setExpr(next);
    setShown(next);
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.45)", justifyContent: "center", padding: 16 }}>
        <View accessibilityViewIsModal style={{ backgroundColor: theme.background, borderRadius: 16, padding: 16, gap: 10, maxWidth: 380, width: "100%", alignSelf: "center", borderWidth: 1, borderColor: theme.divider }}>
          <T bold>Calculator</T>
          <View accessible accessibilityLabel={`Display ${shown}`} accessibilityLiveRegion="polite" style={{ backgroundColor: theme.surface, borderRadius: 10, padding: 12, minHeight: 56, justifyContent: "center" }}>
            <T variant="headline" style={{ textAlign: "right" }} numberOfLines={1} adjustsFontSizeToFit>
              {shown}
            </T>
          </View>
          {KEYS.map((row, i) => (
            <View key={i} style={{ flexDirection: "row", gap: 8 }}>
              {row.map((k, j) => (
                <Pressable
                  key={`${i}-${j}`}
                  accessibilityRole="button"
                  accessibilityLabel={k === "÷" ? "divide" : k === "×" ? "multiply" : k === "−" ? "minus" : k === "⌫" ? "delete" : k === "C" ? "clear" : k === "sqrt(" ? "square root" : k === "^" ? "power" : k}
                  disabled={k === ""}
                  onPress={() => press(k)}
                  style={({ pressed }) => ({
                    flex: 1,
                    minHeight: MIN_TOUCH_TARGET_DP + 4,
                    borderRadius: 10,
                    alignItems: "center",
                    justifyContent: "center",
                    backgroundColor: k === "" ? "transparent" : k === "=" ? theme.primary : theme.surface,
                    borderWidth: k === "" ? 0 : 1,
                    borderColor: theme.border,
                    opacity: pressed ? 0.7 : 1,
                  })}
                >
                  <T bold tone={k === "=" ? "onPrimary" : "primary"}>
                    {k === "sqrt(" ? "√" : k}
                  </T>
                </Pressable>
              ))}
            </View>
          ))}
          <Button label="Close" kind="secondary" onPress={onClose} />
        </View>
      </View>
    </Modal>
  );
}
