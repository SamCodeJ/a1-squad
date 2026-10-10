import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TtlCache } from "../src/common/ttl-cache";
import { TestEnv, bearer, createTestEnv, makeStaff, registerStudent } from "./helpers";

/* ------------------------------------------------------------------ cache */

describe("TtlCache (national leaderboards, R1.17)", () => {
  const t0 = new Date("2026-10-09T09:00:00Z");
  const after = (ms: number) => new Date(t0.getTime() + ms);

  it("computes a value once and serves it until it expires", async () => {
    const cache = new TtlCache<number>();
    let loads = 0;
    const load = async () => ++loads;
    expect(await cache.getOrLoad("a", t0, 60_000, load)).toBe(1);
    expect(await cache.getOrLoad("a", after(59_000), 60_000, load)).toBe(1);
    expect(await cache.getOrLoad("a", after(60_001), 60_000, load)).toBe(2);
    expect(loads).toBe(2);
  });

  it("keeps different keys apart", async () => {
    const cache = new TtlCache<string>();
    expect(await cache.getOrLoad("x", t0, 1000, async () => "X")).toBe("X");
    expect(await cache.getOrLoad("y", t0, 1000, async () => "Y")).toBe("Y");
    expect(await cache.getOrLoad("x", t0, 1000, async () => "again")).toBe("X");
  });

  it("a burst of simultaneous requests costs one computation", async () => {
    const cache = new TtlCache<number>();
    let loads = 0;
    const slow = async () => {
      loads++;
      await new Promise((r) => setTimeout(r, 20));
      return 42;
    };
    const results = await Promise.all(Array.from({ length: 200 }, () => cache.getOrLoad("burst", t0, 60_000, slow)));
    expect(loads).toBe(1);
    expect(new Set(results)).toEqual(new Set([42]));
  });

  it("never caches a failure: the next request tries again", async () => {
    const cache = new TtlCache<number>();
    let n = 0;
    const flaky = async () => {
      if (++n === 1) throw new Error("db down");
      return 7;
    };
    await expect(cache.getOrLoad("k", t0, 60_000, flaky)).rejects.toThrow("db down");
    expect(await cache.getOrLoad("k", t0, 60_000, flaky)).toBe(7);
  });

  it("a time to live of zero turns caching off", async () => {
    const cache = new TtlCache<number>();
    let n = 0;
    await cache.getOrLoad("k", t0, 0, async () => ++n);
    await cache.getOrLoad("k", t0, 0, async () => ++n);
    expect(n).toBe(2);
    expect(cache.size).toBe(0);
  });

  it("is bounded: the oldest entries are dropped past the limit", async () => {
    const cache = new TtlCache<number>(3);
    for (let i = 0; i < 10; i++) await cache.getOrLoad("k" + i, t0, 60_000, async () => i);
    expect(cache.size).toBe(3);
  });
});

/* ------------------------------------------------------- route security */

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv();
}, 120_000);
afterAll(() => env.close());

type Route = { method: string; path: string };

/** Every route Nest registered on the HTTP server. */
function routes(): Route[] {
  const instance = env.app.getHttpAdapter().getInstance();
  const stack: any[] = (instance.router ?? instance._router).stack;
  const out: Route[] = [];
  for (const layer of stack) {
    if (!layer.route) continue;
    for (const method of Object.keys(layer.route.methods)) out.push({ method: method.toUpperCase(), path: layer.route.path as string });
  }
  return out;
}

const fill = (path: string) => path.replace(/:[A-Za-z]+/g, "00000000-0000-4000-8000-000000000000");

/** Routes a signed-out visitor is meant to reach. Everything else must answer 401. Adding a public route means adding it here on purpose. */
const PUBLIC = new Set([
  "GET /auth/nickname",
  "POST /auth/refresh",
  "POST /auth/logout",
  "GET /consent/:id",
  "GET /schools",
  "GET /exams",
]);

describe("route security sweep (deny by default)", () => {
  it("finds the API's routes", () => {
    expect(routes().length).toBeGreaterThan(150);
  });

  it("every route that is not deliberately public refuses a signed-out caller with 401", async () => {
    const leaks: string[] = [];
    const all = routes();
    // Public by design but not in the small list above: login, registration, OTP, webhooks, challenge links, health.
    // These are found by behaviour: they answer something other than 401.
    const open: string[] = [];
    for (const r of all) {
      env.rates.reset();
      const res = await (env.api() as any)[r.method.toLowerCase()](fill(r.path)).send({});
      const id = `${r.method} ${r.path}`;
      if (res.status === 401) continue;
      open.push(id);
      if (!PUBLIC.has(id) && !EXPECTED_OPEN.some((rx) => rx.test(id))) leaks.push(`${id} -> ${res.status}`);
    }
    expect(leaks).toEqual([]);
    // the sweep must actually be exercising the public surface too
    expect(open.length).toBeGreaterThan(5);
  }, 120_000);
});

/** Public-by-design groups, matched by pattern. Reviewed in docs/R1_DESIGN.md section 12. */
const EXPECTED_OPEN = [
  /^POST \/auth\/(otp\/request|otp\/verify|register\/\w+|login\/\w+|password\/\w+|forgot\/\w+)/,
  /^GET \/health/,
  /^GET \/ready/,
  /^GET \/openapi\.json$/,
  /^GET \/docs$/,
  /^POST \/webhooks\/\w+/,
  /^(GET|POST) \/challenges\//,
  /^POST \/consent\//,
  /^GET \/s\//,
  /^POST \/auth\/login$/,
  /^POST \/schools\/licence-requests$/,
  /^POST \/webhooks\//,
  /^(GET|POST) \/public\/challenges\//,
  /^GET \/r\/:code$/,
  /^GET \/share\//,
];

/* ------------------------------------------------- production edition gate */

describe("production serves only live editions", () => {
  it("a draft edition is hidden in production and shown elsewhere", async () => {
    // Local/staging env (the shared one) lists the seeded draft editions.
    const local = await env.api().get("/exams").expect(200);
    expect(local.body.length ?? local.body.exams?.length).toBeGreaterThan(0);

    const prod = await createTestEnv({
      env: { APP_ENV: "production", JWT_ACCESS_SECRET: "k9Jd82nQpL0vXzYt5RmWc3AeHb7UfGs1", OTP_PEPPER: "Zq4Nw8Tr2Ly6Vb0Xc5Mh9Ds3Pf7Kj1Ga" },
    });
    try {
      const hidden = await prod.api().get("/exams").expect(200);
      expect(hidden.body.length ?? hidden.body.exams?.length).toBe(0);

      // Taking one edition live makes exactly that exam appear.
      await prod.pg.query("UPDATE exam_editions SET status = 'live', config = jsonb_set(config, '{confirm}', '[]'::jsonb) WHERE id = (SELECT ed.id FROM exam_editions ed JOIN exams e ON e.id = ed.exam_id WHERE e.code = 'UTME' AND ed.active LIMIT 1)");
      const shown = await prod.api().get("/exams").expect(200);
      const list: Array<{ exam: string }> = shown.body.length !== undefined ? shown.body : shown.body.exams;
      expect(list.map((e) => e.exam)).toEqual(["UTME"]);
    } finally {
      await prod.close();
    }
  }, 120_000);
});

describe("health checks", () => {
  it("/health and /ready answer without signing in and reveal nothing else", async () => {
    expect((await env.api().get("/health").expect(200)).body).toEqual({ status: "ok" });
    expect((await env.api().get("/ready").expect(200)).body).toEqual({ status: "ready" });
  });

  it("/openapi.json lists the live routes and /docs is readable without signing in", async () => {
    const spec = (await env.api().get("/openapi.json").expect(200)).body;
    expect(spec.openapi).toMatch(/^3\./);
    expect(spec.info.title).toMatch(/A1 Squad/i);
    expect(spec.paths["/health"].get).toBeTruthy();
    expect(spec.paths["/admin/kpi"].get.security).toEqual([{ bearer: [] }]);
    expect(spec.paths["/auth/login"].post.security).toEqual([]);
    const html = await env.api().get("/docs").expect(200);
    expect(String(html.text)).toContain("A1 Squad API");
    expect(String(html.text)).toContain("/health");
  });
});

/* --------------------------------------------- sensitive endpoints, spot checks */

describe("sensitive endpoints are closed to the wrong people", () => {
  it("a student cannot read result slips, the KPI dashboard, or the moderation queue", async () => {
    const s = await registerStudent(env, { dob: "2000-01-01" });
    for (const path of ["/admin/real-results", "/admin/real-results/00000000-0000-4000-8000-000000000000/slip", "/admin/kpi", "/admin/kpi/season?exam=UTME", "/admin/real-results-accuracy"]) {
      env.rates.reset();
      await env.api().get(path).set(bearer(s)).expect(403);
    }
  });

  it("a content reviewer cannot see the KPI dashboard or result slips", async () => {
    const editor = await makeStaff(env, "content_reviewer");
    for (const path of ["/admin/kpi", "/admin/real-results"]) {
      env.rates.reset();
      await env.api().get(path).set(bearer(editor)).expect(403);
    }
  });
});
