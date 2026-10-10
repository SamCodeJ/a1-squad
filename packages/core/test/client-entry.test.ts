import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const src = join(__dirname, "..", "src");
const NODE_ONLY = /from\s+"(?:node:[a-z/_]+|crypto|fs|path|child_process|os|net|http|https|stream|zlib)"|\bBuffer\b|require\(/;

/** Every relative module the client entry (transitively) pulls in. */
function reachable(entry: string, seen = new Set<string>()): Set<string> {
  if (seen.has(entry)) return seen;
  seen.add(entry);
  const text = readFileSync(join(src, entry + ".ts"), "utf8");
  for (const m of text.matchAll(/from\s+"\.\/([A-Za-z0-9_-]+)"/g)) reachable(m[1]!, seen);
  return seen;
}

describe("@a1/core/client is safe for the Android app and the web dashboards", () => {
  const files = reachable("client");

  it("pulls in no Node-only modules", () => {
    const offenders = [...files].filter((f) => NODE_ONLY.test(readFileSync(join(src, f + ".ts"), "utf8")));
    expect(offenders).toEqual([]);
  });

  it("leaves out only the modules that use Node crypto", () => {
    const all = readdirSync(src).filter((f) => f.endsWith(".ts")).map((f) => f.replace(/\.ts$/, ""));
    const left = all.filter((f) => !files.has(f)).sort();
    expect(left).toEqual(["index", "payments", "pricing", "security"]);
  });

  it("everything else in the main entry is also in the client entry", () => {
    const index = readFileSync(join(src, "index.ts"), "utf8");
    const exported = [...index.matchAll(/from "\.\/([A-Za-z0-9_-]+)"/g)].map((m) => m[1]!);
    const missing = exported.filter((m) => !files.has(m) && !["payments", "pricing", "security"].includes(m));
    expect(missing).toEqual([]);
  });
});
