import { execSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

/** "Secrets never in code": scan the repository for credentials and key material. */
const root = join(__dirname, "..", "..", "..");
const SKIP = new Set(["node_modules", "dist", ".git", ".next", "coverage", "build"]);
const TEXT = /\.(tsx?|jsx?|mjs|cjs|json|sql|md|ya?ml|env|example|css|html|txt|sh|toml)$/i;

const SECRET_PATTERNS: [string, RegExp][] = [
  ["Paystack/Stripe live key", /\bsk_live_[A-Za-z0-9]{10,}/],
  ["Paystack/Stripe test key", /\bsk_test_[A-Za-z0-9]{16,}/],
  ["Flutterwave secret", /\bFLWSECK(_TEST)?-[A-Za-z0-9]{10,}/],
  ["private key block", /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/],
  ["AWS access key", /\bAKIA[0-9A-Z]{16}\b/],
  ["Google API key", /\bAIza[0-9A-Za-z_-]{35}\b/],
  ["Slack token", /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
  ["GitHub token", /\bgh[pousr]_[A-Za-z0-9]{30,}/],
  ["database URL with password", /postgres(?:ql)?:\/\/[^:\s/]+:(?!password@|\$\{|<)[^@\s]{4,}@(?!localhost|127\.0\.0\.1|db\b|postgres\b)/i],
  ["hard-coded bearer token", /Bearer\s+[A-Za-z0-9_-]{30,}\.[A-Za-z0-9_-]{10,}/],
];

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) walk(full, out);
    else if ((TEXT.test(name) || name.startsWith(".env")) && st.size < 2_000_000) out.push(full);
  }
  return out;
}

describe("secrets never in code", () => {
  it("finds no credentials or private keys in tracked-style source files", () => {
    const hits: string[] = [];
    for (const file of walk(root)) {
      if (file.endsWith("package-lock.json")) continue;
      const text = readFileSync(file, "utf8");
      for (const [name, re] of SECRET_PATTERNS) if (re.test(text)) hits.push(`${relative(root, file).split(sep).join("/")}: ${name}`);
    }
    expect(hits).toEqual([]);
  });

  it("the scanner itself can detect a leaked key (self-test)", () => {
    const fake = "sk_live_" + "a".repeat(24);
    expect(SECRET_PATTERNS.some(([, re]) => re.test(fake))).toBe(true);
    const scheme = "postgres" + "://";
    expect(SECRET_PATTERNS.some(([, re]) => re.test(scheme + "app:S3cretPass!@prod-db.example.com/a1"))).toBe(true);
    expect(SECRET_PATTERNS.some(([, re]) => re.test(scheme + "postgres:postgres@localhost:5432/a1"))).toBe(false);
  });

  it(".env files are git-ignored and only .env.example is committed", () => {
    const ignore = readFileSync(join(root, ".gitignore"), "utf8");
    expect(ignore).toMatch(/^\.env$/m);
    expect(ignore).toMatch(/^!\.env\.example$/m);
    const example = join(root, ".env.example");
    if (existsSync(example)) {
      // every value in the example must be empty or an obvious placeholder
      for (const line of readFileSync(example, "utf8").split(/\r?\n/)) {
        const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
        if (!m) continue;
        const [, key, value] = m;
        if (/(SECRET|KEY|TOKEN|PASSWORD|PEPPER)/.test(key!)) expect(value, key).toMatch(/^$|^change-me|^<.*>$/);
      }
    }
  });

  it("no .env file is tracked by git", () => {
    let tracked = "";
    try {
      tracked = execSync("git ls-files", { cwd: root, encoding: "utf8" });
    } catch {
      return; // not a git checkout (e.g. exported source)
    }
    const envFiles = tracked.split(/\r?\n/).filter((f) => /(^|\/)\.env(\.|$)/.test(f) && !f.endsWith(".env.example"));
    expect(envFiles).toEqual([]);
  });
});
