import katex from "katex";
import "katex/dist/katex.min.css";
import { createElement, useMemo } from "react";
import { hasMath, mathToPlain, splitMath } from "@a1/core/client";
import { useTheme } from "../lib/theme";
import { T, TONE, TProps } from "./Text";

/** Student web app: KaTeX draws real typeset maths into the page. Same splitting rules as Android (see MathText.tsx). */

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\n/g, "<br/>");

export function mathHtml(text: string): string {
  return splitMath(text)
    .map((s) => {
      if (s.kind === "text") return escapeHtml(s.value);
      try {
        return katex.renderToString(s.value, { displayMode: s.kind === "display", throwOnError: false, strict: "ignore", trust: false });
      } catch {
        return `<code>${escapeHtml(s.value)}</code>`;
      }
    })
    .join("");
}

export function MathText({ text, ...rest }: TProps & { text: string }) {
  const { theme, size, lineHeight } = useTheme();
  const variant = rest.variant ?? "body";
  const html = useMemo(() => (hasMath(text) ? mathHtml(text) : null), [text]);
  if (html === null) {
    return (
      <T {...rest} variant={variant}>
        {text}
      </T>
    );
  }
  return createElement("div", {
    role: "text",
    "aria-label": mathToPlain(text),
    style: {
      color: theme[TONE[rest.tone ?? "primary"]],
      fontSize: size(variant),
      lineHeight: `${lineHeight(variant)}px`,
      fontWeight: rest.bold ? 700 : 400,
      overflowWrap: "anywhere",
    },
    dangerouslySetInnerHTML: { __html: html },
  });
}
