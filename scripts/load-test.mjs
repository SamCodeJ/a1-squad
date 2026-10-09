#!/usr/bin/env node
/**
 * A small load test for exam-season peaks (R1.17). No dependencies: Node 20+ only.
 *
 *   node scripts/load-test.mjs --base https://staging.example.com --users 200 --seconds 60
 *
 * Run it against STAGING, never production. Each virtual user loops over a realistic mix of reads
 * (the exam list, the national leaderboard - the heaviest read, measured as "most improved" - and the profile) and reports latency and errors.
 *
 * Options (flag or environment variable):
 *   --base      LOAD_BASE      API address (required)
 *   --users     LOAD_USERS     simultaneous virtual users (default 50)
 *   --seconds   LOAD_SECONDS   how long to run (default 30)
 *   --token     LOAD_TOKEN     a student access token, to include signed-in routes (optional)
 *   --exam      LOAD_EXAM      exam code for the leaderboard (default UTME)
 *   --think     LOAD_THINK_MS  pause between requests per user (default 500, about a student tapping around)
 *
 * Targets to hold (docs/OPERATIONS.md section 12): p95 under 800 ms and under 1 percent errors at the planned
 * peak concurrency. Exit code is 1 when a target is missed, so this can gate a release.
 *
 * Rate limits (R1.1) will answer 429 once one token or address goes over the limit. That is the system working,
 * so 429s are counted separately and are not errors; for a realistic run use several tokens (comma separated).
 */

const arg = (name, env, fallback) => {
  const i = process.argv.indexOf("--" + name);
  if (i > -1 && process.argv[i + 1] !== undefined) return process.argv[i + 1];
  return process.env[env] ?? fallback;
};

const base = (arg("base", "LOAD_BASE", "") || "").replace(/\/$/, "");
const users = Number(arg("users", "LOAD_USERS", 50));
const seconds = Number(arg("seconds", "LOAD_SECONDS", 30));
const tokens = String(arg("token", "LOAD_TOKEN", "")).split(",").map((s) => s.trim()).filter(Boolean);
const exam = arg("exam", "LOAD_EXAM", "UTME");
const think = Number(arg("think", "LOAD_THINK_MS", 500));
const P95_TARGET_MS = 800;
const ERROR_TARGET = 0.01;

if (!base) {
  console.error("Give the staging address: --base https://...");
  process.exit(2);
}
if (/(^|\.)a1squad\.(ng|com)$/i.test(new URL(base).hostname) && !/staging|stg|test/i.test(base)) {
  console.error("That looks like production. Run load tests against staging only.");
  process.exit(2);
}

const mix = [
  { name: "GET /exams", path: "/exams", weight: 3, auth: false },
  { name: "GET /health", path: "/health", weight: 1, auth: false },
  { name: `GET national leaderboard`, path: `/leaderboards/national?exam=${exam}`, weight: 3, auth: true },
  { name: "GET /me", path: "/me", weight: 3, auth: true },
];
const usable = mix.filter((m) => !m.auth || tokens.length > 0);
const bag = usable.flatMap((m) => Array(m.weight).fill(m));

const stats = new Map(); // name -> { ms: number[], ok, limited, errors, bytes }
const stat = (name) => {
  if (!stats.has(name)) stats.set(name, { ms: [], ok: 0, limited: 0, errors: 0, bytes: 0 });
  return stats.get(name);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pct = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] : 0);

async function user(id, until) {
  const token = tokens.length ? tokens[id % tokens.length] : null;
  await sleep(Math.random() * think); // spread the start
  while (Date.now() < until) {
    const m = bag[Math.floor(Math.random() * bag.length)];
    const s = stat(m.name);
    const t0 = performance.now();
    try {
      const res = await fetch(base + m.path, {
        headers: { "accept-encoding": "gzip, br", ...(m.auth && token ? { authorization: "Bearer " + token } : {}) },
        signal: AbortSignal.timeout(15000),
      });
      const body = await res.arrayBuffer();
      s.ms.push(performance.now() - t0);
      s.bytes += body.byteLength;
      if (res.status === 429) s.limited++;
      else if (res.ok) s.ok++;
      else s.errors++;
    } catch {
      s.ms.push(performance.now() - t0);
      s.errors++;
    }
    await sleep(think * (0.5 + Math.random()));
  }
}

console.log(`Load test: ${users} users for ${seconds}s against ${base} (${tokens.length ? tokens.length + " token(s)" : "public routes only"})`);
const until = Date.now() + seconds * 1000;
await Promise.all(Array.from({ length: users }, (_, i) => user(i, until)));

let all = [];
let errors = 0;
let total = 0;
console.log("\nroute".padEnd(34) + "reqs".padStart(7) + "p50".padStart(8) + "p95".padStart(8) + "max".padStart(8) + "err".padStart(6) + "429".padStart(6) + "kB/req".padStart(8));
for (const [name, s] of stats) {
  const sorted = [...s.ms].sort((a, b) => a - b);
  all = all.concat(s.ms);
  errors += s.errors;
  total += s.ms.length;
  console.log(
    name.padEnd(34) +
      String(s.ms.length).padStart(7) +
      pct(sorted, 50).toFixed(0).padStart(8) +
      pct(sorted, 95).toFixed(0).padStart(8) +
      (sorted.at(-1) ?? 0).toFixed(0).padStart(8) +
      String(s.errors).padStart(6) +
      String(s.limited).padStart(6) +
      (s.bytes / 1024 / Math.max(1, s.ms.length)).toFixed(1).padStart(8),
  );
}
all.sort((a, b) => a - b);
const p95 = pct(all, 95);
const errorRate = total ? errors / total : 0;
console.log(`\nOverall: ${total} requests, ${(total / seconds).toFixed(1)}/s, p95 ${p95.toFixed(0)} ms, errors ${(errorRate * 100).toFixed(2)}%`);

const failed = [];
if (p95 > P95_TARGET_MS) failed.push(`p95 ${p95.toFixed(0)} ms is over ${P95_TARGET_MS} ms`);
if (errorRate > ERROR_TARGET) failed.push(`error rate ${(errorRate * 100).toFixed(2)}% is over ${ERROR_TARGET * 100}%`);
if (failed.length) {
  console.error("\nMISSED: " + failed.join("; "));
  process.exit(1);
}
console.log("\nTargets met.");
