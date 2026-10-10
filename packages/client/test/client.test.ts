import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { AddressInfo } from "node:net";
import { TestEnv, createTestEnv, e164, registerStudent, seedBank, uniquePhone } from "../../../apps/api/test/helpers";
import { AnswerQueue, ApiError, FetchLike, MemoryKeyValueStore, MemoryTokenStore, createClient } from "../src";

vi.setConfig({ testTimeout: 60_000 });
let env: TestEnv;
let baseUrl = "";
const UTME4 = ["english", "mathematics", "physics", "chemistry"];

beforeAll(async () => {
  env = await createTestEnv();
  await seedBank(env, { english: 90, mathematics: 60, physics: 50, chemistry: 50 });
  await env.app.listen(0, "127.0.0.1");
  baseUrl = `http://127.0.0.1:${(env.app.getHttpServer().address() as AddressInfo).port}`;
}, 180_000);
afterAll(() => env.close());

function newClient(over: { fetch?: FetchLike; onSignedOut?: () => void } = {}) {
  const tokens = new MemoryTokenStore();
  const api = createClient({ baseUrl, tokens, device: "vitest", ...over });
  return { api, tokens };
}

/** Sign a new adult student up through the client (OTP and all). */
async function signUp(api: ReturnType<typeof createClient>) {
  const phone = uniquePhone();
  env.rates.reset();
  await api.auth.requestOtp(phone, "signup");
  const otp = env.sms.lastCodeTo(e164(phone));
  const nickname = `Client${Math.floor(Math.random() * 1e6)}`;
  const r = await api.auth.registerStudent({ phone, otp, nickname, dateOfBirth: "2000-01-01", acceptTerms: true });
  await api.onboarding.saveExams({ exams: [{ exam: "UTME", subjects: UTME4, primary: true }] });
  return { phone, nickname, ...r };
}

describe("sign-in and tokens", () => {
  it("registers, stores the tokens and reads /me", async () => {
    const { api, tokens } = newClient();
    const s = await signUp(api);
    expect((await tokens.get())?.accessToken).toBeTruthy();
    const me = await api.auth.me();
    expect(me).toMatchObject({ id: s.user.id, nickname: s.nickname, status: "active", consentRequired: false });
  });

  it("surfaces the server's code and message as an ApiError", async () => {
    const { api } = newClient();
    const e = await api.auth.login("nobody@example.com", "wrong-password").catch((x) => x);
    expect(e).toBeInstanceOf(ApiError);
    expect(e.status).toBe(401);
    expect(e.code).toBeTruthy();
    expect(e.message.length).toBeGreaterThan(5);
  });

  it("refreshes an expired access token and retries the request", async () => {
    const { api, tokens } = newClient();
    await signUp(api);
    const t = (await tokens.get())!;
    await tokens.set({ ...t, accessToken: "not-a-real-token" });
    const me = await api.auth.me();
    expect(me.nickname).toBeTruthy();
    expect((await tokens.get())!.accessToken).not.toBe("not-a-real-token");
  });

  it("several requests failing together share ONE refresh (refresh tokens rotate)", async () => {
    let refreshes = 0;
    const counting: FetchLike = (url, init) => {
      if (url.endsWith("/auth/refresh")) refreshes++;
      return fetch(url, init) as ReturnType<FetchLike>;
    };
    const { api, tokens } = newClient({ fetch: counting });
    await signUp(api);
    await tokens.set({ ...(await tokens.get())!, accessToken: "stale" });
    const results = await Promise.all([api.auth.me(), api.rewards.xp(), api.sessions.history(), api.rewards.badges()]);
    expect(results).toHaveLength(4);
    expect(refreshes).toBe(1);
  });

  it("signs out when the refresh token is no good, and tells the app", async () => {
    const out = vi.fn();
    const { api, tokens } = newClient({ onSignedOut: out });
    await signUp(api);
    await tokens.set({ accessToken: "stale", refreshToken: "x".repeat(40) });
    const e = await api.auth.me().catch((x) => x);
    expect(e).toBeInstanceOf(ApiError);
    expect(e.status).toBe(401);
    expect(out).toHaveBeenCalledTimes(1);
    expect(await tokens.get()).toBeNull();
  });

  it("logging out revokes the refresh token on the server", async () => {
    const { api, tokens } = newClient();
    await signUp(api);
    const old = (await tokens.get())!;
    await api.auth.logout();
    expect(await tokens.get()).toBeNull();
    const e = await createClient({ baseUrl }).http.post("/auth/refresh", { refreshToken: old.refreshToken }).catch((x) => x);
    expect(e.status).toBe(401);
  });

  it("a dropped connection is a 'network' error, not a sign-out", async () => {
    const out = vi.fn();
    const down: FetchLike = () => Promise.reject(new TypeError("Network request failed"));
    const { api, tokens } = newClient({ fetch: down, onSignedOut: out });
    await tokens.set({ accessToken: "a", refreshToken: "r".repeat(40) });
    const e = await api.auth.me().catch((x) => x);
    expect(e).toBeInstanceOf(ApiError);
    expect(e.isNetwork).toBe(true);
    expect(out).not.toHaveBeenCalled();
    expect(await tokens.get()).not.toBeNull();
  });
});

describe("a diagnostic test through the client, with autosave", () => {
  it("answers survive a dropped connection and the saved test resumes on a second device", async () => {
    const { api } = newClient();
    await signUp(api);

    const avail = await api.sessions.availability("UTME");
    expect(avail.diagnosticAvailable).toBe(true);

    const paper = await api.sessions.start({ kind: "diagnostic", exam: "UTME" });
    const questions = paper.questions!;
    expect(questions.length).toBe(45);

    // phone one: the connection drops for the first send
    const store = new MemoryKeyValueStore();
    let online = false;
    const queue = new AnswerQueue({
      sessionId: paper.session.id,
      store,
      send: async (answers) => {
        if (!online) throw new ApiError(0, "network", "offline");
        return api.sessions.saveAnswers(paper.session.id, answers);
      },
    });
    for (const q of questions.slice(0, 5)) await queue.record({ questionId: q.id, selectedPosition: 0 });
    await queue.record({ questionId: questions[0]!.id, selectedPosition: 2, flagged: true }); // changed their mind
    expect(queue.pendingCount).toBe(5);
    expect(await queue.flush()).toMatchObject({ status: "offline", pending: 5 });

    // the app is killed and reopened: the queue reloads from local storage
    const reopened = new AnswerQueue({ sessionId: paper.session.id, store, send: (a) => api.sessions.saveAnswers(paper.session.id, a) });
    await reopened.load();
    expect(reopened.pendingCount).toBe(5);
    const sent = await reopened.flush();
    expect(sent).toMatchObject({ status: "sent" });
    expect(reopened.pendingCount).toBe(0);
    expect(await store.getItem(`a1:answers:${paper.session.id}`)).toBeNull();

    // phone two resumes: it gets the saved answers and sequence numbers back
    const second = newClient();
    await second.tokens.set((await api.http.tokens())!);
    const resumed = await second.api.sessions.get(paper.session.id);
    expect(resumed.answers!.find((a) => a.questionId === questions[0]!.id)).toMatchObject({ selectedPosition: 2, flagged: true });
    const q2 = new AnswerQueue({ sessionId: paper.session.id, send: (a) => second.api.sessions.saveAnswers(paper.session.id, a) });
    q2.seedFromServer(resumed.answers!);
    await q2.record({ questionId: questions[0]!.id, selectedPosition: 1 }); // must outrank the saved answer
    expect(await q2.flush()).toMatchObject({ status: "sent", response: { saved: 1, ignored: 0 } });
    const again = await second.api.sessions.get(paper.session.id);
    expect(again.answers!.find((a) => a.questionId === questions[0]!.id)!.selectedPosition).toBe(1);

    // without seeding, a fresh queue's first answer would be IGNORED by the server (seq 1 <= saved seq)
    const naive = new AnswerQueue({ sessionId: paper.session.id, send: (a) => second.api.sessions.saveAnswers(paper.session.id, a) });
    await naive.record({ questionId: questions[0]!.id, selectedPosition: 3 });
    expect(await naive.flush()).toMatchObject({ status: "sent", response: { saved: 0, ignored: 1 } });

    const result = await second.api.sessions.submit(paper.session.id);
    expect(result.result.totalMax).toBeGreaterThan(0);
    expect(result.review).toHaveLength(45);
    expect(result.review[0]!.explanation).toBeTruthy();
    // the finished test closes the queue
    const closed = new AnswerQueue({ sessionId: paper.session.id, send: (a) => second.api.sessions.saveAnswers(paper.session.id, a) });
    await closed.record({ questionId: questions[1]!.id, selectedPosition: 0 });
    expect(await closed.flush()).toMatchObject({ status: "closed" });
    expect(closed.isClosed).toBe(true);
  });

  it("drill answers come back with instant feedback", async () => {
    const { api } = newClient();
    await signUp(api);
    const paper = await api.sessions.start({ kind: "drill", exam: "UTME", subjects: ["mathematics"], count: 5 });
    const q = paper.questions![0]!;
    const queue = new AnswerQueue({ sessionId: paper.session.id, send: (a) => api.sessions.saveAnswers(paper.session.id, a) });
    await queue.record({ questionId: q.id, selectedPosition: 0 });
    const out = await queue.flush();
    expect(out.status).toBe("sent");
    if (out.status === "sent") {
      expect(out.response.feedback).toHaveLength(1);
      expect(typeof out.response.feedback[0]!.correct).toBe("boolean");
      expect(out.response.feedback[0]!.correctPosition).toBeGreaterThanOrEqual(0);
    }
  });

  it("home, plan and rewards are readable by a new student", async () => {
    const { api } = newClient();
    await signUp(api);
    const home = await api.rewards.home("UTME");
    expect(home.streak).toBeDefined();
    expect(home.dailyTarget.questions).toBeGreaterThan(0);
    expect((await api.billing.plans("UTME")) as unknown).toBeTruthy();
    expect((await api.practice.plan("UTME")) as unknown).toBeTruthy();
  });
});

describe("the client only calls routes that exist", () => {
  it("every request the client can make matches a registered API route", () => {
    const source = readFileSync(join(__dirname, "..", "src", "api.ts"), "utf8");
    const calls = [...source.matchAll(/http\.(get|post|put|patch|delete|download)(?:<[^(]*?>)?\(\s*([`"])(.*?)\2/g)].map((m) => ({
      method: m[1] === "download" ? "GET" : m[1]!.toUpperCase(),
      path: m[3]!.replace(/\$\{[^}]*\}/g, ":p").split("?")[0]!,
    }));
    expect(calls.length).toBeGreaterThan(150);

    const instance = env.app.getHttpAdapter().getInstance();
    const stack: { route?: { path: string; methods: Record<string, boolean> } }[] = (instance.router ?? instance._router).stack;
    const registered: { method: string; re: RegExp }[] = [];
    for (const layer of stack) {
      if (!layer.route) continue;
      for (const method of Object.keys(layer.route.methods)) {
        registered.push({ method: method.toUpperCase(), re: new RegExp("^" + layer.route.path.replace(/:[A-Za-z]+/g, "[^/]+").replace(/\./g, "\\.") + "$") });
      }
    }
    const missing = calls.filter((c) => !registered.some((r) => r.method === c.method && r.re.test(c.path.replace(/:p/g, "x"))));
    expect(missing).toEqual([]);
  });
});
