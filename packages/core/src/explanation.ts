/**
 * Explanations after a question (R1.5):
 *  - Every plan: the correct answer and a SHORT explanation.
 *  - Paid plans: the full worked solution, and the explanation of the specific
 *    wrong option the student chose.
 * Explanations are only ever produced for a question the student has already
 * answered (or a finished test), never before.
 */

export interface ExplainSource {
  workedSolution?: string | null;
  /** One entry per option, in the ORIGINAL order; the correct option's may be null. */
  optionExplanations?: readonly (string | null)[] | null;
  correctIndex: number;
}

export const SHORT_EXPLANATION_MAX = 240;

const clean = (s: string | null | undefined) => (s ?? "").trim();

/** Never cut in the middle of a $...$ formula. */
function cutAt(text: string, max: number): string {
  if (text.length <= max) return text;
  let cut = text.slice(0, max);
  const lastStop = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("? "), cut.lastIndexOf("! "));
  if (lastStop > max * 0.4) cut = cut.slice(0, lastStop + 1);
  else {
    const sp = cut.lastIndexOf(" ");
    if (sp > 0) cut = cut.slice(0, sp);
    cut = cut.replace(/[,;:\s]+$/, "") + "...";
  }
  if (((cut.match(/(?<!\\)\$/g) ?? []).length) % 2 === 1) {
    const d = cut.lastIndexOf("$");
    cut = cut.slice(0, d).trimEnd() + "...";
  }
  return cut;
}

/** The brief reason the correct answer is right: its own option note if there is one, else the start of the worked solution. */
export function shortExplanation(q: ExplainSource): string | null {
  const own = clean(q.optionExplanations?.[q.correctIndex]);
  if (own) return cutAt(own, SHORT_EXPLANATION_MAX);
  const worked = clean(q.workedSolution);
  if (!worked) return null;
  return cutAt(worked.split(/\n\s*\n/)[0]!.replace(/\s+/g, " "), SHORT_EXPLANATION_MAX);
}

export interface Explanation {
  short: string | null;
  /** Present only when the plan includes full explanations. */
  workedSolution?: string | null;
  /** Why the option the student picked is wrong (paid; null if they were right or skipped). */
  wrongOption?: string | null;
  /** True when a worked solution exists but the plan does not include it - so the app can offer it honestly. */
  fullAvailableOnUpgrade: boolean;
}

export function explain(q: ExplainSource, selectedIndex: number | null, fullAllowed: boolean): Explanation {
  const worked = clean(q.workedSolution) || null;
  const out: Explanation = { short: shortExplanation(q), fullAvailableOnUpgrade: !fullAllowed && worked !== null };
  if (fullAllowed) {
    out.workedSolution = worked;
    out.wrongOption = selectedIndex !== null && selectedIndex !== q.correctIndex ? clean(q.optionExplanations?.[selectedIndex]) || null : null;
  }
  return out;
}
