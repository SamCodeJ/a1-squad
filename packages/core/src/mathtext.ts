/**
 * Question text is Markdown-ish with LaTeX: `$...$` inline, `$$...$$` display.
 * Every client (Android app, student web, dashboards, CMS preview) splits the
 * text with this one function, then draws the math segments with KaTeX and the
 * rest as plain text. Splitting here (not in each client) keeps them identical.
 *
 * Rules:
 *  - `\$` is a literal dollar sign (prices: "costs \$5"), never a delimiter.
 *  - Text with an unclosed `$` is left as plain text: a typo in the content
 *    must never blank a question in front of a student.
 *  - Money like "N5" has no dollar sign, so the common case needs no escaping.
 */

export type MathSegment = { kind: "text"; value: string } | { kind: "inline"; value: string } | { kind: "display"; value: string };

export function splitMath(input: string): MathSegment[] {
  const out: MathSegment[] = [];
  let text = "";
  const flush = () => {
    if (text) out.push({ kind: "text", value: text });
    text = "";
  };
  let i = 0;
  while (i < input.length) {
    const c = input[i]!;
    if (c === "\\" && input[i + 1] === "$") {
      text += "$";
      i += 2;
      continue;
    }
    if (c !== "$") {
      text += c;
      i++;
      continue;
    }
    const display = input[i + 1] === "$";
    const open = display ? 2 : 1;
    const close = findClose(input, i + open, display);
    if (close === -1) {
      // unclosed: keep the rest as text exactly as written
      text += input.slice(i);
      break;
    }
    const body = input.slice(i + open, close).trim();
    if (body) {
      flush();
      out.push({ kind: display ? "display" : "inline", value: body });
    }
    i = close + open;
  }
  flush();
  return out;
}

function findClose(s: string, from: number, display: boolean): number {
  for (let j = from; j < s.length; j++) {
    if (s[j] === "\\") {
      j++; // skip the escaped character (\$ , \\ , \{ ...)
      continue;
    }
    if (s[j] !== "$") continue;
    if (display) {
      if (s[j + 1] === "$") return j;
    } else {
      return j;
    }
  }
  return -1;
}

/** True when text has any math, so clients can skip the maths renderer for plain text (most English questions). */
export function hasMath(input: string): boolean {
  return splitMath(input).some((s) => s.kind !== "text");
}

/** Plain-text version for places that cannot draw math (notifications, share captions, screen-reader fallback). */
export function mathToPlain(input: string): string {
  return splitMath(input)
    .map((s) => (s.kind === "text" ? s.value : s.value.replace(/\\(?:d|t)?frac\{([^{}]*)\}\{([^{}]*)\}/g, "($1)/($2)").replace(/\\sqrt\{([^{}]*)\}/g, "sqrt($1)").replace(/\\(cdot|times)/g, "x").replace(/[\\{}]/g, "")))
    .join("");
}
