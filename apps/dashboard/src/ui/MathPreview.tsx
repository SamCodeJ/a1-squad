"use client";

import katex from "katex";
import "katex/dist/katex.min.css";
import { useMemo } from "react";
import { hasMath, mathToPlain, splitMath } from "@a1/core/client";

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

/** Live KaTeX preview for the content manager. Same splitting rules as the student app. */
export function MathPreview({ text, label }: { text: string; label?: string }) {
  const html = useMemo(() => (hasMath(text) ? mathHtml(text) : null), [text]);
  if (!text) return <p className="muted">{label ?? "Nothing to preview yet."}</p>;
  if (html === null) return <p>{text}</p>;
  return <div className="math" role="text" aria-label={mathToPlain(text)} dangerouslySetInnerHTML={{ __html: html }} />;
}
