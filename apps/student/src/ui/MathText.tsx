import katex from "katex";
import { useMemo, useState } from "react";
import { View } from "react-native";
import { WebView, WebViewMessageEvent } from "react-native-webview";
import { hasMath, mathToPlain, splitMath } from "@a1/core/client";
import { useTheme } from "../lib/theme";
import { T, TONE, TProps } from "./Text";

/**
 * Question text with LaTeX ($...$ inline, $$...$$ display) on Android.
 *
 * Plain text (most English questions) is an ordinary <Text>: no WebView, no cost.
 * Text with maths is drawn by KaTeX into MathML and shown in one small WebView
 * (Android's WebView draws MathML natively, so no KaTeX fonts or CSS have to be
 * bundled and the app stays small). KaTeX runs in the app's own JS, so rendering
 * works offline. If KaTeX cannot parse a formula it shows the source text rather than failing.
 *
 * NOT YET CHECKED ON A PHYSICAL DEVICE: the first thing to try on a handset is a
 * question with a fraction and a square root, with the system font size at its largest.
 */

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\n/g, "<br/>");

export function mathHtml(text: string, o: { color: string; background: string; fontPx: number; lineHeightPx: number; bold?: boolean }): string {
  const body = splitMath(text)
    .map((s) => {
      if (s.kind === "text") return escapeHtml(s.value);
      try {
        return katex.renderToString(s.value, { output: "mathml", displayMode: s.kind === "display", throwOnError: false, strict: "ignore", trust: false });
      } catch {
        return `<code>${escapeHtml(s.value)}</code>`;
      }
    })
    .join("");
  return `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"/><style>
html,body{margin:0;padding:0;background:${o.background};color:${o.color};font-family:sans-serif;font-size:${o.fontPx}px;line-height:${o.lineHeightPx}px;font-weight:${o.bold ? 700 : 400};overflow:hidden;word-wrap:break-word}
math{font-size:1.1em} math[display=block]{margin:6px 0}
</style></head><body><div id="m">${body}</div>
<script>function send(){var h=document.getElementById('m').getBoundingClientRect().height;window.ReactNativeWebView.postMessage(String(Math.ceil(h)));}
window.addEventListener('load',function(){send();setTimeout(send,150);});</script></body></html>`;
}

export function MathText({ text, ...rest }: TProps & { text: string }) {
  const { theme, size, lineHeight } = useTheme();
  const variant = rest.variant ?? "body";
  const math = useMemo(() => hasMath(text), [text]);
  const [height, setHeight] = useState(lineHeight(variant) + 8);

  if (!math) {
    return (
      <T {...rest} variant={variant}>
        {text}
      </T>
    );
  }
  const colour = theme[TONE[rest.tone ?? "primary"]];
  const html = mathHtml(text, { color: colour, background: "transparent", fontPx: size(variant), lineHeightPx: lineHeight(variant), bold: rest.bold });
  const onMessage = (e: WebViewMessageEvent) => {
    const h = Number(e.nativeEvent.data);
    if (Number.isFinite(h) && h > 0) setHeight(h + 4);
  };
  return (
    // the picture is not readable by a screen reader, so the wrapper carries a plain-text version
    <View accessible accessibilityLabel={mathToPlain(text)} style={{ height, width: "100%" }} pointerEvents="none">
      <WebView
        originWhitelist={["about:blank"]}
        source={{ html }}
        scrollEnabled={false}
        onMessage={onMessage}
        javaScriptEnabled
        domStorageEnabled={false}
        allowFileAccess={false}
        setSupportMultipleWindows={false}
        style={{ backgroundColor: "transparent" }}
        importantForAccessibility="no-hide-descendants"
      />
    </View>
  );
}
