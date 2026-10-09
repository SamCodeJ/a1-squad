import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(__dirname, "..", "..", "..");
const SCAN_DIRS = ["packages", "apps"];
const EXT = /\.(tsx?|jsx?|css|scss|html|dart|kt|xml)$/;
const SKIP_DIRS = new Set(["node_modules", "dist", ".next", "build", "coverage", ".git"]);
// Hex colours (#RGB, #RRGGBB, #RRGGBBAA). Allowed only in the theme token file.
const HEX = /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b/g;
const ALLOWED = new Set([join("packages", "theme", "src", "tokens.ts").split(sep).join("/")]);

function walk(dir: string, out: string[] = []): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of entries) {
    if (SKIP_DIRS.has(name)) continue;
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) walk(full, out);
    else if (EXT.test(name)) out.push(full);
  }
  return out;
}

describe("design tokens are the only place colours are defined", () => {
  it("finds no hard-coded hex colours outside packages/theme/src/tokens.ts", () => {
    const offenders: string[] = [];
    for (const d of SCAN_DIRS) {
      for (const file of walk(join(root, d))) {
        const rel = relative(root, file).split(sep).join("/");
        if (ALLOWED.has(rel)) continue;
        // Tests may mention hex values to assert on them.
        if (/\/test\//.test(rel) || /\.test\.tsx?$/.test(rel)) continue;
        const matches = readFileSync(file, "utf8").match(HEX);
        if (matches) offenders.push(`${rel}: ${[...new Set(matches)].join(", ")}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
