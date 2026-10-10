/**
 * A small, safe calculator engine for the on-screen calculator in the test player.
 * It never uses eval: input is turned into tokens and evaluated with a recursive-descent parser.
 *
 * Supports + - x / ( ) % . , unary minus, sqrt( ), and squaring (x²). Division by zero and
 * malformed input return null so the screen shows "Error" instead of crashing.
 */

type Token = { t: "num"; v: number } | { t: "op"; v: string };

function tokenize(src: string): Token[] | null {
  const out: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    if (c === " ") {
      i++;
      continue;
    }
    if (/[0-9.]/.test(c)) {
      let j = i;
      while (j < src.length && /[0-9.]/.test(src[j]!)) j++;
      const n = Number(src.slice(i, j));
      if (!Number.isFinite(n) || (src.slice(i, j).match(/\./g) ?? []).length > 1) return null;
      out.push({ t: "num", v: n });
      i = j;
      continue;
    }
    if (src.startsWith("sqrt", i)) {
      out.push({ t: "op", v: "sqrt" });
      i += 4;
      continue;
    }
    if ("+-*/()%^".includes(c)) {
      out.push({ t: "op", v: c });
      i++;
      continue;
    }
    return null;
  }
  return out;
}

export function evaluate(src: string): number | null {
  const tokens = tokenize(src.replace(/×/g, "*").replace(/÷/g, "/").replace(/−/g, "-"));
  if (!tokens || tokens.length === 0) return null;
  let pos = 0;
  const peek = () => tokens[pos];
  const isOp = (v: string) => {
    const t = peek();
    return !!t && t.t === "op" && t.v === v;
  };

  function expr(): number | null {
    let left = term();
    if (left === null) return null;
    while (isOp("+") || isOp("-")) {
      const op = (tokens![pos++] as { v: string }).v;
      const right = term();
      if (right === null) return null;
      left = op === "+" ? left + right : left - right;
    }
    return left;
  }
  function term(): number | null {
    let left = power();
    if (left === null) return null;
    while (isOp("*") || isOp("/")) {
      const op = (tokens![pos++] as { v: string }).v;
      const right = power();
      if (right === null) return null;
      if (op === "/" && right === 0) return null;
      left = op === "*" ? left * right : left / right;
    }
    return left;
  }
  function power(): number | null {
    const base = unary();
    if (base === null) return null;
    if (isOp("^")) {
      pos++;
      const exp = power();
      if (exp === null) return null;
      const r = Math.pow(base, exp);
      return Number.isFinite(r) ? r : null;
    }
    return base;
  }
  function unary(): number | null {
    if (isOp("-")) {
      pos++;
      const v = unary();
      return v === null ? null : -v;
    }
    if (isOp("+")) {
      pos++;
      return unary();
    }
    return postfix();
  }
  function postfix(): number | null {
    let v = primary();
    if (v === null) return null;
    while (isOp("%")) {
      pos++;
      v = v / 100;
    }
    return v;
  }
  function primary(): number | null {
    const t = peek();
    if (!t) return null;
    if (t.t === "num") {
      pos++;
      return t.v;
    }
    if (t.v === "sqrt") {
      pos++;
      if (!isOp("(")) return null;
      pos++;
      const inner = expr();
      if (inner === null || !isOp(")") || inner < 0) return null;
      pos++;
      return Math.sqrt(inner);
    }
    if (t.v === "(") {
      pos++;
      const inner = expr();
      if (inner === null || !isOp(")")) return null;
      pos++;
      return inner;
    }
    return null;
  }

  const result = expr();
  if (result === null || pos !== tokens.length || !Number.isFinite(result)) return null;
  return result;
}

/** Display form: at most 10 significant digits, no floating-point noise (0.1+0.2 shows 0.3). */
export function formatResult(n: number): string {
  const rounded = Number(n.toPrecision(10));
  return String(rounded);
}
