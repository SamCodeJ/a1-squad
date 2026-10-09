/**
 * Numeric sanity check for AI-drafted worked solutions (R1.13).
 * The model's stated final answer is compared with the option the author marked
 * correct. A mismatch means: do NOT trust the draft, a human must look.
 * Non-numeric answers return "not_applicable"; this is a safety net, not a verifier.
 */

export type NumericCheck = "match" | "mismatch" | "not_applicable";

const UNICODE_FRACTIONS: Record<string, number> = { "½": 0.5, "¼": 0.25, "¾": 0.75, "⅓": 1 / 3, "⅔": 2 / 3, "⅕": 0.2, "⅛": 0.125 };

/** Strip common LaTeX/units so "$\\frac{3}{4}$ m/s" -> "3/4". Returns null when no single number is found. */
export function parseNumber(text: string): number | null {
  let t = text
    .replace(/\\left|\\right|\\,|\\;|\\!|\\ /g, "")
    .replace(/\\(?:d|t)?frac\{\s*(-?[\d.]+)\s*\}\{\s*(-?[\d.]+)\s*\}/g, "($1)/($2)")
    .replace(/\\times|\\cdot|×/g, "*")
    .replace(/\\%|%/g, "")
    .replace(/[$\s]/g, "")
    .replace(/,(?=\d{3}\b)/g, "") // thousands separators
    .replace(/\u2212/g, "-");
  for (const [ch, v] of Object.entries(UNICODE_FRACTIONS)) t = t.replace(ch, `+${v}`);

  // a/b
  const frac = /^(-?\(?[\d.]+\)?)\/(\(?-?[\d.]+\)?)/.exec(t);
  if (frac) {
    const a = Number(frac[1]!.replace(/[()]/g, ""));
    const b = Number(frac[2]!.replace(/[()]/g, ""));
    if (Number.isFinite(a) && Number.isFinite(b) && b !== 0) return a / b;
  }
  // scientific notation: 3.2*10^5 or 3.2*10^{5}
  const sci = /^(-?[\d.]+)\*10\^\{?(-?\d+)\}?/.exec(t);
  if (sci) return Number(sci[1]) * 10 ** Number(sci[2]);

  const m = /^-?(?:\d+\.?\d*|\.\d+)/.exec(t.replace(/^[a-zA-Z]+=/, "").replace(/^\+/, ""));
  if (!m) return null;
  const n = Number(m[0]);
  return Number.isFinite(n) ? n : null;
}

/**
 * Compare the correct option with the model's final answer, to 1% relative tolerance
 * (or 0.005 absolute near zero) so rounding differences do not raise false alarms.
 */
export function checkNumericAnswer(correctOptionText: string, modelFinalAnswer: string | null | undefined): NumericCheck {
  if (!modelFinalAnswer) return "not_applicable";
  const a = parseNumber(correctOptionText);
  const b = parseNumber(modelFinalAnswer);
  if (a === null || b === null) return "not_applicable";
  const tolerance = Math.max(0.005, Math.abs(a) * 0.01);
  return Math.abs(a - b) <= tolerance ? "match" : "mismatch";
}
