import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Account, TestEnv, bearer, createTestEnv, e164, loginWithOtp, makeStaff, registerStudent, uniquePhone } from "./helpers";
import { EntitlementService } from "../src/modules/billing/entitlement.service";
import { FLW_HASH } from "./fake-gateways";

vi.setConfig({ testTimeout: 60_000 });
const BASE_TIME = new Date("2026-10-09T09:00:00Z");
const SEASON_END = "2027-06-30T23:00:00.000Z"; // end of 30 June 2027, Lagos time
const DAY = 86_400_000;
const EARLY_BIRD = 500_000; // seed: season price while the early-bird window is open
const SEASON = 650_000;
const WEEKLY = 50_000;

let env: TestEnv;
let admin: Account;

beforeAll(async () => {
  env = await createTestEnv();
  admin = await makeStaff(env, "platform_admin", { nickname: "BillingAdmin" });
}, 120_000);
afterAll(() => env.close());
beforeEach(() => {
  env.rates.reset();
  env.clock.set(new Date(BASE_TIME));
});

// ------------------------------------------------------------------ helpers

const student = () => registerStudent(env, { dob: "2000-01-01" });
const examId = async (code = "UTME") => (await env.pg.query<{ id: string }>("SELECT id FROM exams WHERE code = $1", [code])).rows[0]!.id;

async function makeParent(children: Account[], email?: string): Promise<Account> {
  const phone = uniquePhone();
  const nickname = `Parent${Math.random().toString(36).slice(2, 8)}`;
  const u = await env.pg.query<{ id: string }>("INSERT INTO users (phone, email, nickname, status) VALUES ($1,$2,$3,'active') RETURNING id", [e164(phone), email ?? null, nickname]);
  const id = u.rows[0]!.id;
  await env.pg.query("INSERT INTO user_roles (user_id, role, verified_at) VALUES ($1,'parent', now())", [id]);
  for (const c of children) await env.pg.query("INSERT INTO parent_links (parent_id, student_id, status, method) VALUES ($1,$2,'active','consent_otp')", [id, c.id]);
  return loginWithOtp(env, phone, id, nickname);
}

const quote = (who: Account, body: Record<string, unknown>) => env.api().post("/billing/quote").set(bearer(who)).send({ exam: "UTME", ...body });
const checkout = (who: Account, body: Record<string, unknown>) => env.api().post("/billing/checkout").set(bearer(who)).send({ exam: "UTME", ...body });
const hook = (h: { raw: string; headers: Record<string, string> }, gateway = "paystack") => env.api().post(`/webhooks/${gateway}`).set(h.headers).send(h.raw);
const me = async (who: Account, exam = "UTME") => (await env.api().get(`/billing/me?exam=${exam}`).set(bearer(who)).expect(200)).body as { plan: string; passes: { plan: string; expiresAt: string; exam: string }[] };

/** Start a checkout and have the customer pay on the provider's page, then deliver the signed webhook. */
async function buy(who: Account, body: Record<string, unknown>, pay = true): Promise<string> {
  const c = await checkout(who, body).expect(201);
  const reference = c.body.reference as string;
  if (pay) {
    env.providers.pay(reference);
    await hook(env.providers.paystackHook(reference)).expect(200);
  }
  return reference;
}

async function fakePaid(payer: Account, who: Account, plan: "weekly" | "season", amountKobo: number, at = env.clock.now()) {
  const ref = `fake_${Math.random().toString(36).slice(2)}_${Date.now()}`;
  await env.pg.query(
    `INSERT INTO payments (reference, purpose, payer_id, student_id, plan, exam_id, gateway, status, amount_kobo, list_kobo, paid_at, receipt_no)
     VALUES ($1,'pass',$2,$3,$4,$5,'paystack','success',$6,$6,$7,$8)`,
    [ref, payer.id, who.id, plan, await examId(), amountKobo, at, `RCP-TEST-${Math.random().toString().slice(2, 8)}`],
  );
  return ref;
}

/** Redeem a voucher as a brand-new student (the student is created BEFORE the request is built). */
async function redeemAsNewStudent(code: string) {
  const s = await student();
  await env.api().post("/billing/vouchers/redeem").set(bearer(s)).send({ code }).expect(200);
}

const audit = async (permission: string) => (await env.pg.query<{ target_id: string; after: unknown }>("SELECT target_id, after FROM audit_log WHERE permission = $1 ORDER BY at DESC", [permission])).rows;
const binary = (res: NodeJS.ReadableStream, cb: (e: Error | null, b: Buffer) => void) => {
  const chunks: Buffer[] = [];
  res.on("data", (c: Buffer) => chunks.push(c));
  res.on("end", () => cb(null, Buffer.concat(chunks)));
};

// ------------------------------------------------------------------ catalog and quote

describe("what is for sale and what it costs", () => {
  it("lists both passes with the early-bird Season price while it lasts", async () => {
    const s = await student();
    const r = await env.api().get("/billing/plans?exam=UTME").set(bearer(s)).expect(200);
    expect(r.body.plan).toBe("free");
    const [weekly, season] = r.body.passes;
    expect(weekly).toMatchObject({ plan: "weekly", priceKobo: WEEKLY, available: true, days: 7 });
    expect(season).toMatchObject({ plan: "season", priceKobo: EARLY_BIRD, regularPriceKobo: SEASON, earlyBird: { untilDay: "2026-12-31" }, endsOn: "2027-06-30" });
    expect(r.body.siblingDiscountPercent).toBe(25);
  });

  it("the early-bird price ends on its last day", async () => {
    const s = await student();
    env.clock.set(new Date("2026-12-31T22:00:00Z")); // 23:00 Lagos on the last day
    expect((await quote(s, { plan: "season" }).expect(201)).body.netKobo).toBe(EARLY_BIRD);
    env.clock.set(new Date("2026-12-31T23:30:00Z")); // 00:30 Lagos on 1 January
    const q = await quote(s, { plan: "season" }).expect(201);
    expect(q.body).toMatchObject({ netKobo: SEASON, earlyBirdApplied: false });
    expect((await env.api().get("/billing/plans?exam=UTME").set(bearer(s))).body.passes[1].earlyBird).toBeNull();
  });

  it("quotes the weekly pass and shows what is charged", async () => {
    const s = await student();
    const q = await quote(s, { plan: "weekly" }).expect(201);
    expect(q.body).toMatchObject({ plan: "weekly", exam: "UTME", listKobo: WEEKLY, netKobo: WEEKLY, currency: "NGN", discount: { source: null, kobo: 0 }, upgradeCreditKobo: 0 });
  });

  it("the client cannot name its own price", async () => {
    const s = await student();
    const q = await quote(s, { plan: "season", amountKobo: 100, netKobo: 100, priceKobo: 100 }).expect(201);
    expect(q.body.netKobo).toBe(EARLY_BIRD);
    const c = await checkout(s, { plan: "season", amountKobo: 100 }).expect(201);
    expect(c.body.amountKobo).toBe(EARLY_BIRD);
    expect(env.providers.initCalls.at(-1)!.amountKobo).toBe(EARLY_BIRD);
  });

  it("rejects logged-out callers and nonsense input", async () => {
    await env.api().post("/billing/quote").send({ plan: "weekly", exam: "UTME" }).expect(401);
    const s = await student();
    await quote(s, { plan: "monthly" }).expect(400);
    await quote(s, { plan: "weekly", exam: "GCE" }).expect(400);
    await quote(s, { plan: "weekly", studentId: "not-a-uuid" }).expect(400);
  });

  it("a student cannot buy for, or quote for, someone else", async () => {
    const a = await student();
    const b = await student();
    await quote(a, { plan: "weekly", studentId: b.id }).expect(403);
    await checkout(a, { plan: "weekly", studentId: b.id }).expect(403);
  });

  it("a linked parent can pay for their child, and only their child", async () => {
    const child = await student();
    const stranger = await student();
    const parent = await makeParent([child]);
    const q = await quote(parent, { plan: "weekly", studentId: child.id }).expect(201);
    expect(q.body.student.id).toBe(child.id);
    await quote(parent, { plan: "weekly", studentId: stranger.id }).expect(403);
    await env.pg.query("UPDATE parent_links SET status = 'revoked' WHERE parent_id = $1", [parent.id]);
    await quote(parent, { plan: "weekly", studentId: child.id }).expect(403);
  });

  it("refuses when the student already holds a Season Pass for the exam", async () => {
    const s = await student();
    await buy(s, { plan: "season" });
    const r = await quote(s, { plan: "season" }).expect(409);
    expect(r.body.error).toBe("already_have_pass");
    await quote(s, { plan: "weekly" }).expect(409);
  });

  it("refuses a season pass when no season is open", async () => {
    const s = await student();
    const q = await quote(s, { plan: "season", exam: "UTME" });
    expect(q.status).toBe(201);
    env.clock.set(new Date("2027-07-02T09:00:00Z"));
    const r = await quote(s, { plan: "season" }).expect(409);
    expect(r.body.error).toBe("no_active_season");
    // a weekly pass does not need a season
    await quote(s, { plan: "weekly" }).expect(201);
  });
});

// ------------------------------------------------------------------ checkout and webhooks

describe("paying: the webhook is the source of truth", () => {
  it("checkout creates a pending payment, calls the provider with the server's amount, and grants nothing yet", async () => {
    const s = await student();
    const c = await checkout(s, { plan: "weekly" }).expect(201);
    expect(c.body).toMatchObject({ status: "pending", amountKobo: WEEKLY, gateway: "paystack" });
    expect(c.body.reference).toMatch(/^a1_[0-9a-f]{30}$/);
    expect(c.body.checkoutUrl).toBe(`https://checkout.paystack.test/${c.body.reference}`);
    const init = env.providers.initCalls.at(-1)!;
    expect(init).toMatchObject({ reference: c.body.reference, amountKobo: WEEKLY });
    expect(init.email).toMatch(/@pay\.a1squad\.example$/); // phone-only students get a placeholder address
    expect(init.callbackUrl).toContain(`/pay/return?reference=${c.body.reference}`);
    expect((await me(s)).plan).toBe("free");
  });

  it("a verified webhook with the right amount grants the Season Pass to the end of the season", async () => {
    const s = await student();
    const ref = await buy(s, { plan: "season" });
    const m = await me(s);
    expect(m.plan).toBe("season");
    expect(m.passes).toHaveLength(1);
    expect(new Date(m.passes[0]!.expiresAt).toISOString()).toBe(SEASON_END);
    const p = await env.api().get(`/billing/payments/${ref}`).set(bearer(s)).expect(200);
    expect(p.body).toMatchObject({ status: "success", amountKobo: EARLY_BIRD, earlyBird: true });
    expect(p.body.receiptNo).toMatch(/^RCP-2026-\d{6}$/);
    // the pass is tied to the payment that bought it
    const sub = (await env.pg.query<{ payment_id: string; source: string; source_ref: string }>("SELECT payment_id, source, source_ref FROM subscriptions WHERE user_id = $1", [s.id])).rows[0]!;
    expect(sub.source).toBe("payment");
    expect(sub.source_ref).toBe(ref);
    expect(sub.payment_id).not.toBeNull();
  });

  it("a Season Pass covers only its own exam", async () => {
    const s = await student();
    await buy(s, { plan: "season" });
    expect((await me(s, "UTME")).plan).toBe("season");
    expect((await me(s, "WASSCE")).plan).toBe("free");
  });

  it("rejects a webhook with a bad, missing or wrong-secret signature, and grants nothing", async () => {
    const s = await student();
    const c = await checkout(s, { plan: "weekly" }).expect(201);
    const ref = c.body.reference as string;
    env.providers.pay(ref);
    const good = env.providers.paystackHook(ref);
    await env.api().post("/webhooks/paystack").set("content-type", "application/json").send(good.raw).expect(401);
    await env.api().post("/webhooks/paystack").set({ ...good.headers, "x-paystack-signature": "deadbeef" }).send(good.raw).expect(401);
    await hook(env.providers.paystackHook(ref, { secret: "some-other-secret-value" })).expect(401);
    // the body was changed after signing (an attacker raising the amount, say)
    await env.api().post("/webhooks/paystack").set(good.headers).send(good.raw.replace(`"amount":${WEEKLY}`, `"amount":${WEEKLY * 2}`)).expect(401);
    expect((await me(s)).plan).toBe("free");
    expect((await env.api().get(`/billing/payments/${ref}`).set(bearer(s))).body.status).toBe("pending");
    await hook(good).expect(200);
    expect((await me(s)).plan).toBe("weekly");
  });

  it("webhooks need no login but are not an open door: unknown gateways are refused", async () => {
    await env.api().post("/webhooks/mpesa").send({}).expect(404);
  });

  it("is idempotent: the same delivery twice, or a different event for a settled payment, grants once", async () => {
    const s = await student();
    const ref = await buy(s, { plan: "weekly" });
    const again = await hook(env.providers.paystackHook(ref)).expect(200);
    expect(again.body.outcome).toBe("duplicate");
    const other = await hook(env.providers.paystackHook(ref, { id: 99999 })).expect(200);
    expect(other.body.outcome).toBe("duplicate");
    const count = (await env.pg.query<{ n: string }>("SELECT count(*)::text AS n FROM subscriptions WHERE user_id = $1", [s.id])).rows[0]!.n;
    expect(count).toBe("1");
  });

  it("simultaneous deliveries still grant exactly once", async () => {
    const s = await student();
    const c = await checkout(s, { plan: "weekly" }).expect(201);
    const ref = c.body.reference as string;
    env.providers.pay(ref);
    const h = env.providers.paystackHook(ref);
    const results = await Promise.all(Array.from({ length: 5 }, () => hook(h)));
    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    expect(results.filter((r) => r.body.outcome === "granted")).toHaveLength(1);
    const subs = await env.pg.query("SELECT 1 FROM subscriptions WHERE user_id = $1", [s.id]);
    expect(subs.rows).toHaveLength(1);
    const receipts = await env.pg.query("SELECT 1 FROM payments WHERE reference = $1 AND receipt_no IS NOT NULL", [ref]);
    expect(receipts.rows).toHaveLength(1);
  });

  it("a wrong amount grants nothing and flags the payment for a person to look at", async () => {
    const s = await student();
    const c = await checkout(s, { plan: "season" }).expect(201);
    const ref = c.body.reference as string;
    env.providers.pay(ref);
    const r = await hook(env.providers.paystackHook(ref, { amountKobo: 5_000 })).expect(200);
    expect(r.body.outcome).toBe("amount_mismatch");
    expect((await me(s)).plan).toBe("free");
    const list = await env.api().get("/admin/payments?status=flagged").set(bearer(admin)).expect(200);
    const row = list.body.payments.find((p: { reference: string }) => p.reference === ref);
    expect(row.flagReason).toMatch(/Expected 500000 NGN, got 5000 NGN/);
  });

  it("an event for an unknown reference, or for another gateway's payment, is ignored", async () => {
    const s = await student();
    const c = await checkout(s, { plan: "weekly" }).expect(201);
    env.providers.pay(c.body.reference);
    const stranger = env.providers.paystackHook("a1_" + "0".repeat(30), { amountKobo: WEEKLY, id: 5 });
    expect((await hook(stranger).expect(200)).body.outcome).toBe("ignored");
    // a Flutterwave-signed delivery for a Paystack payment
    env.providers.txs.get(c.body.reference)!.status = "success";
    const flw = env.providers.flutterwaveHook(c.body.reference);
    expect((await hook(flw, "flutterwave").expect(200)).body.outcome).toBe("ignored");
    expect((await me(s)).plan).toBe("free");
  });

  it("a failed charge is recorded, and the same payment can still succeed if the customer retries", async () => {
    const s = await student();
    const c = await checkout(s, { plan: "weekly" }).expect(201);
    const ref = c.body.reference as string;
    await hook(env.providers.paystackHook(ref, { event: "charge.failed", id: 11 })).expect(200);
    expect((await env.api().get(`/billing/payments/${ref}`).set(bearer(s))).body.status).toBe("failed");
    expect((await me(s)).plan).toBe("free");
    env.providers.pay(ref);
    await hook(env.providers.paystackHook(ref, { id: 12 })).expect(200);
    expect((await me(s)).plan).toBe("weekly");
  });

  it("a failed charge arriving after success never undoes it", async () => {
    const s = await student();
    const ref = await buy(s, { plan: "weekly" });
    await hook(env.providers.paystackHook(ref, { event: "charge.failed", id: 77 })).expect(200);
    expect((await env.api().get(`/billing/payments/${ref}`).set(bearer(s))).body.status).toBe("success");
    expect((await me(s)).plan).toBe("weekly");
  });

  it("if the provider is down at checkout the payment is closed and nothing is charged", async () => {
    const s = await student();
    env.providers.down = true;
    const r = await checkout(s, { plan: "weekly" }).expect(502);
    env.providers.down = false;
    expect(r.body.error).toBe("payment_provider_error");
    const rows = await env.pg.query<{ status: string }>("SELECT status FROM payments WHERE payer_id = $1", [s.id]);
    expect(rows.rows.map((x) => x.status)).toEqual(["failed"]);
    await checkout(s, { plan: "weekly" }).expect(201);
  });

  it("checkout is rate limited", async () => {
    const s = await student();
    let last = 201;
    for (let i = 0; i < 31 && last === 201; i++) last = (await checkout(s, { plan: "weekly" })).status;
    expect(last).toBe(429);
  });
});

describe("'I paid but nothing happened': the app asks, and the server asks the gateway", () => {
  it("settles a payment whose webhook has not arrived", async () => {
    const s = await student();
    const c = await checkout(s, { plan: "weekly" }).expect(201);
    const ref = c.body.reference as string;
    const before = await env.api().post(`/billing/payments/${ref}/verify`).set(bearer(s)).expect(200);
    expect(before.body.status).toBe("pending"); // not paid yet: nothing happens
    expect((await me(s)).plan).toBe("free");
    env.providers.pay(ref);
    const after = await env.api().post(`/billing/payments/${ref}/verify`).set(bearer(s)).expect(200);
    expect(after.body.status).toBe("success");
    expect((await me(s)).plan).toBe("weekly");
    // the webhook turning up later changes nothing
    expect((await hook(env.providers.paystackHook(ref)).expect(200)).body.outcome).toBe("duplicate");
    expect((await env.pg.query("SELECT 1 FROM subscriptions WHERE user_id = $1", [s.id])).rows).toHaveLength(1);
  });

  it("uses the gateway's amount, so a cheaper real payment is flagged, not honoured", async () => {
    const s = await student();
    const c = await checkout(s, { plan: "season" }).expect(201);
    env.providers.pay(c.body.reference, { amountKobo: 10_000 });
    const r = await env.api().post(`/billing/payments/${c.body.reference}/verify`).set(bearer(s)).expect(200);
    expect(r.body.status).toBe("flagged");
    expect((await me(s)).plan).toBe("free");
  });

  it("only the payer or the student can look at or verify a payment", async () => {
    const s = await student();
    const other = await student();
    const c = await checkout(s, { plan: "weekly" }).expect(201);
    await env.api().get(`/billing/payments/${c.body.reference}`).set(bearer(other)).expect(404);
    await env.api().post(`/billing/payments/${c.body.reference}/verify`).set(bearer(other)).expect(404);
    await env.api().get(`/billing/payments/${c.body.reference}`).set(bearer(s)).expect(200);
  });

  it("merely opening the payment, or calling the app's return page, cannot mark it paid", async () => {
    const s = await student();
    const c = await checkout(s, { plan: "weekly" }).expect(201);
    for (let i = 0; i < 3; i++) await env.api().get(`/billing/payments/${c.body.reference}`).set(bearer(s)).expect(200);
    await env.api().get(`/pay/return?reference=${c.body.reference}&status=success`).expect(404);
    expect((await me(s)).plan).toBe("free");
  });

  it("a provider outage during verify is reported kindly and changes nothing", async () => {
    const s = await student();
    const c = await checkout(s, { plan: "weekly" }).expect(201);
    env.providers.down = true;
    const r = await env.api().post(`/billing/payments/${c.body.reference}/verify`).set(bearer(s)).expect(502);
    env.providers.down = false;
    expect(r.body.error).toBe("payment_provider_error");
  });
});

describe("Flutterwave", () => {
  let flw: TestEnv;
  let who: Account;
  beforeAll(async () => {
    flw = await createTestEnv({ env: { PAYMENT_GATEWAY: "flutterwave" } });
    who = await registerStudent(flw, { dob: "2000-01-01" });
  }, 120_000);
  afterAll(() => flw.close());

  it("starts checkout in naira, accepts its verif-hash, and re-checks the transaction before granting", async () => {
    const c = await flw.api().post("/billing/checkout").set(bearer(who)).send({ exam: "UTME", plan: "weekly" }).expect(201);
    expect(c.body.gateway).toBe("flutterwave");
    expect(flw.providers.initCalls.at(-1)).toMatchObject({ gateway: "flutterwave", amountKobo: WEEKLY });
    const ref = c.body.reference as string;

    // a delivery that says "successful" while the transaction is NOT paid is not trusted
    const lie = await flw.api().post("/webhooks/flutterwave").set(flw.providers.flutterwaveHook(ref).headers).send(flw.providers.flutterwaveHook(ref).raw).expect(200);
    expect(lie.body.handled).toBe(false);
    expect((await flw.api().get("/billing/me?exam=UTME").set(bearer(who))).body.plan).toBe("free");

    // wrong shared secret
    const bad = flw.providers.flutterwaveHook(ref, { hash: "nope" });
    await flw.api().post("/webhooks/flutterwave").set(bad.headers).send(bad.raw).expect(401);

    flw.providers.pay(ref);
    const ok = flw.providers.flutterwaveHook(ref);
    expect(ok.headers["verif-hash"]).toBe(FLW_HASH);
    const r = await flw.api().post("/webhooks/flutterwave").set(ok.headers).send(ok.raw).expect(200);
    expect(r.body.outcome).toBe("granted");
    expect((await flw.api().get("/billing/me?exam=UTME").set(bearer(who))).body.plan).toBe("weekly");
  });

  it("a delivery whose amount differs from the verified transaction is not trusted", async () => {
    const another = await registerStudent(flw, { dob: "2000-01-01" });
    const c = await flw.api().post("/billing/checkout").set(bearer(another)).send({ exam: "UTME", plan: "weekly" }).expect(201);
    flw.providers.pay(c.body.reference);
    const forged = flw.providers.flutterwaveHook(c.body.reference, { amountKobo: 100 });
    const r = await flw.api().post("/webhooks/flutterwave").set(forged.headers).send(forged.raw).expect(200);
    expect(r.body.handled).toBe(false);
    expect((await flw.pg.query<{ status: string }>("SELECT status FROM payments WHERE reference = $1", [c.body.reference])).rows[0]!.status).toBe("pending");
  });
});

// ------------------------------------------------------------------ weekly passes

describe("weekly passes", () => {
  it("give seven days, and a second one stacks after the first", async () => {
    const s = await student();
    await buy(s, { plan: "weekly" });
    const first = new Date((await me(s)).passes[0]!.expiresAt).getTime();
    expect(first - env.clock.now().getTime()).toBe(7 * DAY);
    await buy(s, { plan: "weekly" });
    const m = await me(s);
    const latest = Math.max(...m.passes.map((p) => new Date(p.expiresAt).getTime()));
    expect(latest - env.clock.now().getTime()).toBe(14 * DAY);
  });

  it("run out on time", async () => {
    const s = await student();
    await buy(s, { plan: "weekly" });
    env.clock.advance(7 * DAY + 60_000);
    expect((await me(s)).plan).toBe("free");
  });

  it("unlock the paid features (and only for the paid exam)", async () => {
    const s = await student();
    const ent = env.app.get(EntitlementService);
    expect(await ent.can(s.id, "full_explanations", await examId())).toBe(false);
    await buy(s, { plan: "weekly" });
    expect(await ent.can(s.id, "full_explanations", await examId())).toBe(true);
    expect(await ent.can(s.id, "readiness_report", await examId())).toBe(false); // season and school only
    expect(await ent.can(s.id, "full_explanations", await examId("WASSCE"))).toBe(false);
  });
});

// ------------------------------------------------------------------ upgrade credit, discounts, coupons

describe("Weekly Pass spending counts toward the Season Pass", () => {
  it("is deducted from the Season Pass, and used up once", async () => {
    const s = await student();
    await buy(s, { plan: "weekly" });
    await buy(s, { plan: "weekly" });
    const q = await quote(s, { plan: "season" }).expect(201);
    expect(q.body).toMatchObject({ listKobo: EARLY_BIRD, upgradeCreditKobo: 2 * WEEKLY, netKobo: EARLY_BIRD - 2 * WEEKLY });
    const ref = await buy(s, { plan: "season" });
    const p = await env.api().get(`/billing/payments/${ref}`).set(bearer(s)).expect(200);
    expect(p.body).toMatchObject({ amountKobo: 400_000, upgradeCreditKobo: 100_000, status: "success" });
    expect((await env.pg.query("SELECT 1 FROM payments WHERE credited_to IS NOT NULL")).rows.length).toBeGreaterThanOrEqual(2);
  });

  it("only counts what THIS payer spent for THIS student and exam", async () => {
    const s = await student();
    const other = await student();
    const parent = await makeParent([s]);
    await fakePaid(other, s, "weekly", WEEKLY); // someone else's money
    await fakePaid(parent, s, "weekly", WEEKLY * 3);
    const q = await quote(parent, { plan: "season", studentId: s.id }).expect(201);
    expect(q.body.upgradeCreditKobo).toBe(WEEKLY * 3);
    const mine = await quote(s, { plan: "season" }).expect(201);
    expect(mine.body.upgradeCreditKobo).toBe(0); // the credit follows the person who paid, not the student
  });

  it("is reduced by refunds, and never counts a refunded weekly pass", async () => {
    const s = await student();
    const ref = await buy(s, { plan: "weekly" });
    expect((await quote(s, { plan: "season" }).expect(201)).body.upgradeCreditKobo).toBe(WEEKLY);
    await env.api().post(`/admin/payments/${ref}/refund`).set(bearer(admin)).send({ reason: "Customer request" }).expect(201);
    expect((await quote(s, { plan: "season" }).expect(201)).body.upgradeCreditKobo).toBe(0);
  });

  it("can never take the charge below the minimum payment", async () => {
    const s = await student();
    for (let i = 0; i < 14; i++) await fakePaid(s, s, "weekly", WEEKLY); // 14 x N500 = N7,000, more than the pass
    const q = await quote(s, { plan: "season" }).expect(201);
    expect(q.body.netKobo).toBe(10_000);
    expect(q.body.upgradeCreditKobo).toBe(EARLY_BIRD - 10_000);
    const ref = await buy(s, { plan: "season" });
    expect((await env.api().get(`/billing/payments/${ref}`).set(bearer(s))).body.amountKobo).toBe(10_000);
    expect((await me(s)).plan).toBe("season");
  });
});

describe("sibling discount", () => {
  it("gives 25% off when a parent buys the same pass for a second child, but not the first", async () => {
    const [a, b, c] = [await student(), await student(), await student()];
    const parent = await makeParent([a, b, c]);
    const first = await quote(parent, { plan: "season", studentId: a.id }).expect(201);
    expect(first.body).toMatchObject({ netKobo: EARLY_BIRD, siblingDiscountApplied: false });
    await buy(parent, { plan: "season", studentId: a.id });
    const second = await quote(parent, { plan: "season", studentId: b.id }).expect(201);
    expect(second.body).toMatchObject({ netKobo: 375_000, siblingDiscountApplied: true, discount: { source: "sibling", kobo: 125_000 } });
    await buy(parent, { plan: "season", studentId: b.id });
    expect((await quote(parent, { plan: "season", studentId: c.id }).expect(201)).body.netKobo).toBe(375_000);
    // the sibling discount is for the same pass type, and a student buying alone never gets it
    expect((await quote(parent, { plan: "weekly", studentId: c.id }).expect(201)).body.netKobo).toBe(WEEKLY);
    expect((await quote(c, { plan: "season" }).expect(201)).body.siblingDiscountApplied).toBe(false);
  });

  it("does not stack with a coupon: the better one wins", async () => {
    const [a, b] = [await student(), await student()];
    const parent = await makeParent([a, b]);
    await buy(parent, { plan: "season", studentId: a.id });
    await env.api().post("/admin/coupons").set(bearer(admin)).send({ code: "TENOFF", kind: "percent", value: 10 }).expect(201);
    await env.api().post("/admin/coupons").set(bearer(admin)).send({ code: "FORTYOFF", kind: "percent", value: 40 }).expect(201);
    const weak = await quote(parent, { plan: "season", studentId: b.id, coupon: "tenoff" }).expect(201);
    expect(weak.body).toMatchObject({ netKobo: 375_000, discount: { source: "sibling" } });
    const strong = await quote(parent, { plan: "season", studentId: b.id, coupon: "FORTYOFF" }).expect(201);
    expect(strong.body).toMatchObject({ netKobo: 300_000, discount: { source: "coupon", kobo: 200_000 } });
  });

  it("is not given for a child who is no longer linked", async () => {
    const [a, b] = [await student(), await student()];
    const parent = await makeParent([a, b]);
    await buy(parent, { plan: "season", studentId: a.id });
    await env.pg.query("UPDATE parent_links SET status = 'revoked' WHERE parent_id = $1 AND student_id = $2", [parent.id, a.id]);
    expect((await quote(parent, { plan: "season", studentId: b.id }).expect(201)).body.siblingDiscountApplied).toBe(false);
  });
});

describe("coupons", () => {
  const make = (over: Record<string, unknown>) => env.api().post("/admin/coupons").set(bearer(admin)).send({ kind: "percent", value: 10, ...over });

  it("apply a percentage or a fixed amount", async () => {
    await make({ code: "PCT20", value: 20 }).expect(201);
    await make({ code: "FIXED1000", kind: "fixed", value: 100_000 }).expect(201);
    const s = await student();
    expect((await quote(s, { plan: "season", coupon: "pct20" }).expect(201)).body).toMatchObject({ netKobo: 400_000, coupon: { code: "PCT20", applied: true } });
    expect((await quote(s, { plan: "season", coupon: " fixed1000 " }).expect(201)).body.netKobo).toBe(400_000);
  });

  it("are only used up when a payment succeeds, not when someone merely asks for a quote or abandons checkout", async () => {
    await make({ code: "ONCEONLY", maxRedemptions: 1 }).expect(201);
    const [a, b] = [await student(), await student()];
    await quote(a, { plan: "season", coupon: "ONCEONLY" }).expect(201);
    await buy(a, { plan: "season", coupon: "ONCEONLY" }, false); // abandoned
    expect((await quote(b, { plan: "season", coupon: "ONCEONLY" }).expect(201)).body.netKobo).toBe(450_000);
    await buy(a, { plan: "season", coupon: "ONCEONLY" });
    const used = await quote(b, { plan: "season", coupon: "ONCEONLY" }).expect(400);
    expect(used.body).toMatchObject({ error: "coupon_invalid", reason: "used_up" });
    const row = (await env.pg.query<{ n: string }>("SELECT count(*)::text AS n FROM coupon_redemptions")).rows[0]!;
    expect(Number(row.n)).toBeGreaterThanOrEqual(1);
  });

  it("allow each person only their per-user limit", async () => {
    await make({ code: "MYONE", perUserLimit: 1 }).expect(201);
    const s = await student();
    await buy(s, { plan: "weekly", coupon: "MYONE" });
    const again = await quote(s, { plan: "weekly", coupon: "MYONE" }).expect(400);
    expect(again.body.reason).toBe("already_used");
  });

  it("explain why a code was refused", async () => {
    await make({ code: "WEEKLYONLY", plans: ["weekly"] }).expect(201);
    await make({ code: "WASSCEONLY", exam: "WASSCE" }).expect(201);
    await make({ code: "LATER", startsAt: "2027-02-01T00:00:00Z" }).expect(201);
    await make({ code: "PAST", startsAt: "2026-01-01T00:00:00Z", endsAt: "2026-02-01T00:00:00Z" }).expect(201);
    const off = await make({ code: "SWITCHEDOFF" }).expect(201);
    await env.api().patch(`/admin/coupons/${off.body.id}`).set(bearer(admin)).send({ active: false }).expect(200);
    const s = await student();
    const reason = async (code: string, plan = "season") => (await quote(s, { plan, coupon: code }).expect(400)).body.reason;
    expect(await reason("WEEKLYONLY")).toBe("wrong_plan");
    expect(await reason("WASSCEONLY")).toBe("wrong_exam");
    expect(await reason("LATER")).toBe("not_started");
    expect(await reason("PAST")).toBe("expired");
    expect(await reason("SWITCHEDOFF")).toBe("inactive");
    expect(await reason("NOSUCHCODE")).toBe("unknown");
    await quote(s, { plan: "weekly", coupon: "WEEKLYONLY" }).expect(201);
  });

  it("cannot take a payment below the minimum, even at 100% off", async () => {
    await make({ code: "FREEBIE", value: 100 }).expect(201);
    const s = await student();
    expect((await quote(s, { plan: "season", coupon: "FREEBIE" }).expect(201)).body.netKobo).toBe(10_000);
  });

  it("are managed by admins only, with sensible limits, and every change is audited", async () => {
    const s = await student();
    await env.api().post("/admin/coupons").set(bearer(s)).send({ code: "HACK", kind: "percent", value: 90 }).expect(403);
    await env.api().get("/admin/coupons").set(bearer(s)).expect(403);
    await make({ code: "OVER", value: 150 }).expect(400);
    await make({ code: "bad code!" }).expect(400);
    const c = await make({ code: "AUDITED" }).expect(201);
    await make({ code: "audited" }).expect(409);
    expect((await audit("admin:pricing:write")).some((a) => a.target_id === c.body.id)).toBe(true);
    const list = await env.api().get("/admin/coupons").set(bearer(admin)).expect(200);
    expect(list.body.coupons.find((x: { code: string }) => x.code === "AUDITED")).toMatchObject({ kind: "percent", value: 10, redeemed: 0 });
  });
});

// ------------------------------------------------------------------ receipts

describe("receipts", () => {
  it("are available to the payer and the student, as JSON and as a PDF", async () => {
    const child = await student();
    const parent = await makeParent([child], "parent.receipts@example.com");
    const ref = await buy(parent, { plan: "season", studentId: child.id });
    const json = await env.api().get(`/billing/payments/${ref}/receipt`).set(bearer(parent)).expect(200);
    expect(json.body).toMatchObject({ reference: ref, totalKobo: EARLY_BIRD, currency: "NGN", status: "success", student: child.nickname });
    expect(json.body.receiptNo).toMatch(/^RCP-2026-\d{6}$/);
    expect(json.body.lines[0]).toMatchObject({ label: "Season Pass - UTME", amountKobo: EARLY_BIRD });
    await env.api().get(`/billing/payments/${ref}/receipt`).set(bearer(child)).expect(200);

    const file = await env.api().get(`/billing/payments/${ref}/receipt.pdf`).set(bearer(parent)).buffer(true).parse(binary as never).expect(200);
    expect(file.headers["content-type"]).toMatch(/application\/pdf/);
    expect(file.headers["cache-control"]).toMatch(/no-store/);
    expect((file.body as Buffer).subarray(0, 5).toString()).toBe("%PDF-");
    expect(file.headers["content-disposition"]).toContain(json.body.receiptNo);
  });

  it("show discounts and credit as their own lines, and the receipt is emailed to the payer", async () => {
    const [a, b] = [await student(), await student()];
    const parent = await makeParent([a, b], "parent.email@example.com");
    await buy(parent, { plan: "season", studentId: a.id });
    const ref = await buy(parent, { plan: "season", studentId: b.id });
    const r = await env.api().get(`/billing/payments/${ref}/receipt`).set(bearer(parent)).expect(200);
    expect(r.body.lines.map((l: { label: string }) => l.label)).toEqual(["Season Pass - UTME", "Sibling discount"]);
    expect(r.body.lines.reduce((s: number, l: { amountKobo: number }) => s + l.amountKobo, 0)).toBe(r.body.totalKobo);
    expect(env.email.sent.filter((e) => e.to === "parent.email@example.com" && /receipt/i.test(e.subject))).toHaveLength(2);
  });

  it("receipts get unique, increasing numbers", async () => {
    const s = await student();
    const a = await buy(s, { plan: "weekly" });
    const b = await buy(s, { plan: "weekly" });
    const nos = [a, b].map(async (r) => (await env.api().get(`/billing/payments/${r}/receipt`).set(bearer(s))).body.receiptNo as string);
    const [x, y] = await Promise.all(nos);
    expect(x).not.toBe(y);
    expect(Number(y!.slice(-6))).toBeGreaterThan(Number(x!.slice(-6)));
  });

  it("do not exist until the payment is confirmed, and strangers cannot read them", async () => {
    const s = await student();
    const stranger = await student();
    const c = await checkout(s, { plan: "weekly" }).expect(201);
    const early = await env.api().get(`/billing/payments/${c.body.reference}/receipt`).set(bearer(s)).expect(409);
    expect(early.body.error).toBe("no_receipt");
    const ref = await buy(s, { plan: "weekly" });
    await env.api().get(`/billing/payments/${ref}/receipt`).set(bearer(stranger)).expect(404);
    await env.api().get(`/billing/payments/${ref}/receipt.pdf`).set(bearer(stranger)).expect(404);
  });

  it("the payment history lists what you paid or received", async () => {
    const child = await student();
    const parent = await makeParent([child]);
    const ref = await buy(parent, { plan: "weekly", studentId: child.id });
    for (const who of [parent, child]) {
      const l = await env.api().get("/billing/payments").set(bearer(who)).expect(200);
      expect(l.body.payments.map((p: { reference: string }) => p.reference)).toContain(ref);
    }
    const nobody = await student();
    expect((await env.api().get("/billing/payments").set(bearer(nobody))).body.payments).toEqual([]);
  });
});

// ------------------------------------------------------------------ refunds

describe("refunds", () => {
  const refund = (ref: string, body: Record<string, unknown>, who = admin) => env.api().post(`/admin/payments/${ref}/refund`).set(bearer(who)).send(body);

  it("a full refund goes back through the gateway, ends the access it bought, and is audited", async () => {
    const s = await student();
    const ref = await buy(s, { plan: "season" });
    expect((await me(s)).plan).toBe("season");
    const r = await refund(ref, { reason: "Paid by mistake" }).expect(201);
    expect(r.body).toMatchObject({ status: "refunded", refundedKobo: EARLY_BIRD, accessEnded: true });
    expect(env.providers.refundCalls.at(-1)).toMatchObject({ gateway: "paystack", reference: ref, amountKobo: EARLY_BIRD });
    expect((await me(s)).plan).toBe("free");
    const p = await env.api().get(`/admin/payments/${ref}`).set(bearer(admin)).expect(200);
    expect(p.body.status).toBe("refunded");
    expect(p.body.refunds).toHaveLength(1);
    expect(p.body.events.length).toBeGreaterThanOrEqual(1);
    const a = (await audit("admin:refunds:process")).find((x) => x.target_id === ref);
    expect(a).toBeTruthy();
    expect(JSON.stringify(a!.after)).toContain("Paid by mistake");
  });

  it("a partial refund keeps the access; refunding the rest later ends it; you cannot refund more than was paid", async () => {
    const s = await student();
    const ref = await buy(s, { plan: "season" });
    const part = await refund(ref, { amountKobo: 100_000, reason: "Goodwill" }).expect(201);
    expect(part.body).toMatchObject({ status: "partially_refunded", refundedKobo: 100_000, accessEnded: false });
    expect((await me(s)).plan).toBe("season");
    await refund(ref, { amountKobo: 400_001, reason: "Too much" }).expect(400);
    const rest = await refund(ref, { reason: "Rest of it" }).expect(201);
    expect(rest.body).toMatchObject({ status: "refunded", refundedKobo: EARLY_BIRD, accessEnded: true });
    expect((await me(s)).plan).toBe("free");
    await refund(ref, { reason: "Again" }).expect(409);
  });

  it("only finance admins may refund, and only confirmed payments", async () => {
    const s = await student();
    const ref = await buy(s, { plan: "weekly" });
    await refund(ref, { reason: "I want my money back" }, s as never).expect(403);
    const reviewer = await makeStaff(env, "content_reviewer");
    await refund(ref, { reason: "nope nope" }, reviewer).expect(403);
    const pending = await checkout(s, { plan: "weekly" }).expect(201);
    await refund(pending.body.reference, { reason: "not paid yet" }).expect(409);
    await refund("a1_doesnotexistdoesnotexist", { reason: "ghost payment" }).expect(404);
    await refund(ref, { reason: "x" }).expect(400);
  });

  it("if the gateway refuses, nothing changes and the admin is told", async () => {
    const s = await student();
    const ref = await buy(s, { plan: "weekly" });
    env.providers.failRefunds = true;
    const r = await refund(ref, { reason: "Gateway will say no" }).expect(502);
    env.providers.failRefunds = false;
    expect(r.body.error).toBe("refund_failed");
    expect((await me(s)).plan).toBe("weekly");
    expect((await env.api().get(`/admin/payments/${ref}`).set(bearer(admin))).body.status).toBe("success");
  });

  it("can record a refund that was made outside the platform without calling the gateway", async () => {
    const s = await student();
    const ref = await buy(s, { plan: "weekly" });
    const calls = env.providers.refundCalls.length;
    const r = await refund(ref, { reason: "Refunded from the Paystack dashboard", recordOnly: true }).expect(201);
    expect(r.body.status).toBe("refunded");
    expect(env.providers.refundCalls).toHaveLength(calls);
    const row = await env.pg.query<{ status: string }>("SELECT status FROM refunds WHERE payment_id = (SELECT id FROM payments WHERE reference = $1)", [ref]);
    expect(row.rows[0]!.status).toBe("recorded_manually");
  });

  it("a late duplicate webhook cannot bring a refunded payment back", async () => {
    const s = await student();
    const ref = await buy(s, { plan: "weekly" });
    await refund(ref, { reason: "Changed their mind" }).expect(201);
    await hook(env.providers.paystackHook(ref, { id: 31337 })).expect(200);
    expect((await me(s)).plan).toBe("free");
    expect((await env.pg.query<{ status: string }>("SELECT status FROM payments WHERE reference = $1", [ref])).rows[0]!.status).toBe("refunded");
  });

  it("support can grant a pass without a payment, and it is audited", async () => {
    const s = await student();
    const r = await env.api().post("/admin/grants").set(bearer(admin)).send({ studentId: s.id, plan: "weekly", exam: "UTME", reason: "Failed payment resolved offline" }).expect(201);
    expect((await me(s)).plan).toBe("weekly");
    expect((await audit("admin:users:support")).some((a) => a.target_id === r.body.subscriptionId)).toBe(true);
    await env.api().post("/admin/grants").set(bearer(s)).send({ studentId: s.id, plan: "season", exam: "UTME", reason: "self service" }).expect(403);
  });
});

// ------------------------------------------------------------------ admin configuration

describe("admin: prices, limits, seasons and settings", () => {
  it("shows prices, effective limits and seasons", async () => {
    const r = await env.api().get("/admin/billing/overview").set(bearer(admin)).expect(200);
    expect(r.body.prices.map((p: { plan: string; amountKobo: number }) => [p.plan, p.amountKobo]).sort()).toEqual([["season", SEASON], ["weekly", WEEKLY]]);
    expect(r.body.limits.free.dailyDrillQuestions).toBe(20);
    expect(r.body.settings).toMatchObject({ minChargeKobo: 10_000, siblingDiscountPercent: 25, commissionBasis: "sold" });
    expect(r.body.seasons.length).toBeGreaterThanOrEqual(2);
  });

  it("a price change applies to new quotes only, never to payments already made", async () => {
    const s = await student();
    const old = await buy(s, { plan: "weekly" });
    const set = await env.api().put("/admin/billing/prices/weekly").set(bearer(admin)).send({ amountKobo: 70_000 }).expect(200);
    expect(set.body).toMatchObject({ plan: "weekly", amountKobo: 70_000, durationDays: 7, active: true });
    const t = await student();
    expect((await quote(t, { plan: "weekly" }).expect(201)).body.netKobo).toBe(70_000);
    expect((await env.api().get(`/billing/payments/${old}`).set(bearer(s))).body.amountKobo).toBe(WEEKLY);
    const entry = (await audit("admin:pricing:write")).find((a) => a.target_id === "weekly");
    expect(entry).toBeTruthy();
    await env.api().put("/admin/billing/prices/weekly").set(bearer(admin)).send({ amountKobo: WEEKLY }).expect(200);
  });

  it("refuses prices that are too low, the wrong role, or an unknown plan", async () => {
    const s = await student();
    await env.api().put("/admin/billing/prices/weekly").set(bearer(admin)).send({ amountKobo: 50 }).expect(400);
    await env.api().put("/admin/billing/prices/weekly").set(bearer(s)).send({ amountKobo: 50_000 }).expect(403);
    await env.api().put("/admin/billing/prices/lifetime").set(bearer(admin)).send({ amountKobo: 50_000 }).expect(400);
    await env.api().put("/admin/billing/prices/weekly").set(bearer(admin)).send({ amountKobo: 50_000, durationDays: null }).expect(400);
  });

  it("a plan can be switched off", async () => {
    await env.api().put("/admin/billing/prices/weekly").set(bearer(admin)).send({ amountKobo: WEEKLY, active: false }).expect(200);
    const s = await student();
    const r = await quote(s, { plan: "weekly" }).expect(409);
    expect(r.body.error).toBe("plan_unavailable");
    expect((await env.api().get("/billing/plans?exam=UTME").set(bearer(s))).body.passes[0].available).toBe(false);
    await env.api().put("/admin/billing/prices/weekly").set(bearer(admin)).send({ amountKobo: WEEKLY, active: true }).expect(200);
  });

  describe("limits", () => {
    const set = (body: Record<string, unknown>) => env.api().put("/admin/billing/limits").set(bearer(admin)).send(body);
    const limits = () => env.app.get(EntitlementService).limits();
    afterAll(async () => {
      await env.pg.query("DELETE FROM plan_settings WHERE key = 'limits'");
    });

    it("can be changed and take effect for everyone", async () => {
      const r = await set({ free: { dailyDrillQuestions: 30, mocksPerMonth: 2 } }).expect(200);
      expect(r.body.limits.free).toMatchObject({ dailyDrillQuestions: 30, mocksPerMonth: 2, topicReportTopics: 3 });
      expect((await limits()).free.dailyDrillQuestions).toBe(30);
      expect((await audit("admin:plans:write")).length).toBeGreaterThan(0);
      // changes build on each other
      await set({ free: { topicReportTopics: 5 } }).expect(200);
      expect((await limits()).free).toMatchObject({ dailyDrillQuestions: 30, topicReportTopics: 5 });
    });

    it("can open a depth feature to a lower plan", async () => {
      await set({ free: { depth: { mistake_bank: true } } }).expect(200);
      const s = await student();
      expect(await env.app.get(EntitlementService).can(s.id, "mistake_bank")).toBe(true);
      await set({ free: { depth: { mistake_bank: false } } }).expect(200);
      expect(await env.app.get(EntitlementService).can(s.id, "mistake_bank")).toBe(false);
    });

    it("refuses anything that breaks a product rule", async () => {
      const low = await set({ free: { dailyDrillQuestions: 2 } }).expect(400);
      expect(low.body.error).toBe("limits_invalid");
      expect(low.body.message).toMatch(/at least 5 practice questions/);
      await set({ free: { mocksPerMonth: 0 } }).expect(400);
      await set({ weekly: { dailyDrillQuestions: 10 } }).expect(400); // paid must not allow less than free
      await set({ free: { depth: { prediction: true }, dailyDrillQuestions: null }, weekly: { depth: { prediction: false } } }).expect(400);
      expect((await limits()).free.dailyDrillQuestions).toBeGreaterThanOrEqual(5);
    });

    it("cannot paywall a growth feature, or invent a feature", async () => {
      await set({ free: { depth: { sharing: false } } }).expect(400);
      await set({ free: { depth: { leaderboards: false } } }).expect(400);
      await set({ free: { depth: { made_up: true } } }).expect(400);
      await set({ platinum: { dailyDrillQuestions: 1 } }).expect(400);
    });

    it("is for plan admins only", async () => {
      const s = await student();
      await env.api().put("/admin/billing/limits").set(bearer(s)).send({ free: { dailyDrillQuestions: 1000 } }).expect(403);
      await env.api().put("/admin/billing/limits").send({}).expect(401);
    });
  });

  describe("seasons", () => {
    it("can be created and edited, with sensible dates, and are audited", async () => {
      const bad = await env.api().post("/admin/seasons").set(bearer(admin)).send({ exam: "UTME", startsOn: "2027-08-01", endsOn: "2027-07-01" }).expect(400);
      expect(bad.body.error).toBe("season_dates_invalid");
      await env.api().post("/admin/seasons").set(bearer(admin)).send({ exam: "UTME", startsOn: "2027-08-01", endsOn: "2028-06-30", earlyBirdUntil: "2028-07-01", earlyBirdPriceKobo: 400_000 }).expect(400);
      await env.api().post("/admin/seasons").set(bearer(admin)).send({ exam: "UTME", startsOn: "2027-08-01", endsOn: "2028-06-30", earlyBirdUntil: "2027-12-01" }).expect(400);
      const ok = await env.api().post("/admin/seasons").set(bearer(admin)).send({ exam: "UTME", startsOn: "2027-08-01", endsOn: "2028-06-30", earlyBirdUntil: "2027-12-01", earlyBirdPriceKobo: 400_000 }).expect(201);
      const edited = await env.api().patch(`/admin/seasons/${ok.body.id}`).set(bearer(admin)).send({ endsOn: "2028-07-15" }).expect(200);
      expect(edited.body.endsOn).toBe("2028-07-15");
      await env.api().patch(`/admin/seasons/${ok.body.id}`).set(bearer(admin)).send({ endsOn: "2027-07-01" }).expect(400);
      await env.api().patch("/admin/seasons/00000000-0000-4000-8000-000000000000").set(bearer(admin)).send({ endsOn: "2028-07-15" }).expect(404);
      expect((await audit("admin:plans:write")).some((a) => a.target_id === ok.body.id)).toBe(true);
      await env.pg.query("DELETE FROM seasons WHERE id = $1", [ok.body.id]);
    });

    it("moving a season's end date changes how long NEW Season Passes last", async () => {
      const list = await env.api().get("/admin/billing/overview").set(bearer(admin)).expect(200);
      const utme = list.body.seasons.find((s: { exam: string }) => s.exam === "UTME");
      await env.api().patch(`/admin/seasons/${utme.id}`).set(bearer(admin)).send({ endsOn: "2027-07-15" }).expect(200);
      const s = await student();
      await buy(s, { plan: "season" });
      expect(new Date((await me(s)).passes[0]!.expiresAt).toISOString()).toBe("2027-07-15T23:00:00.000Z");
      await env.api().patch(`/admin/seasons/${utme.id}`).set(bearer(admin)).send({ endsOn: "2027-06-30" }).expect(200);
    });

    it("a season that ends before a payment is confirmed is flagged for a refund, not silently granted", async () => {
      const s = await student();
      const c = await checkout(s, { plan: "season" }).expect(201);
      env.providers.pay(c.body.reference);
      env.clock.set(new Date("2027-07-05T09:00:00Z"));
      await hook(env.providers.paystackHook(c.body.reference)).expect(200);
      env.clock.set(new Date(BASE_TIME));
      expect((await me(s)).plan).toBe("free");
      const p = await env.api().get(`/admin/payments/${c.body.reference}`).set(bearer(admin)).expect(200);
      expect(p.body.status).toBe("flagged");
      expect(p.body.flagReason).toMatch(/refund/);
    });
  });

  it("settings (minimum charge, sibling discount, commission) are validated and audited", async () => {
    const set = (b: Record<string, unknown>) => env.api().put("/admin/billing/settings").set(bearer(admin)).send(b);
    const r = await set({ siblingDiscountPercent: 20 }).expect(200);
    expect(r.body.siblingDiscountPercent).toBe(20);
    const [a, b] = [await student(), await student()];
    const parent = await makeParent([a, b]);
    await buy(parent, { plan: "weekly", studentId: a.id });
    expect((await quote(parent, { plan: "weekly", studentId: b.id }).expect(201)).body.netKobo).toBe(40_000);
    await set({ siblingDiscountPercent: 25 }).expect(200);
    await set({ siblingDiscountPercent: 95 }).expect(400);
    await set({ minChargeKobo: 5 }).expect(400);
    await set({ resellerCommissionRate: 0.9 }).expect(400);
    await set({ nonsense: 1 }).expect(400);
    await env.api().put("/admin/billing/settings").set(bearer(a)).send({ siblingDiscountPercent: 90 }).expect(403);
  });

  it("payments can be searched by admins only", async () => {
    const s = await student();
    const ref = await buy(s, { plan: "weekly" });
    const found = await env.api().get(`/admin/payments?reference=${ref}`).set(bearer(admin)).expect(200);
    expect(found.body.payments).toHaveLength(1);
    expect(found.body.payments[0]).toMatchObject({ reference: ref, status: "success", student: { id: s.id }, payer: { id: s.id } });
    expect((await env.api().get(`/admin/payments?studentId=${s.id}`).set(bearer(admin))).body.payments.length).toBeGreaterThan(0);
    await env.api().get("/admin/payments").set(bearer(s)).expect(403);
    await env.api().get("/admin/payments?status=bogus").set(bearer(admin)).expect(400);
  });
});

// ------------------------------------------------------------------ vouchers and resellers

describe("vouchers", () => {
  const batch = (body: Record<string, unknown>) => env.api().post("/admin/voucher-batches").set(bearer(admin)).send({ name: "Test batch", plan: "season", exam: "UTME", quantity: 3, ...body });
  const redeem = (who: Account, code: string, extra: Record<string, unknown> = {}) => env.api().post("/billing/vouchers/redeem").set(bearer(who)).send({ code, ...extra });

  it("codes are created in bulk, shown once, and stored only as keyed hashes", async () => {
    const r = await batch({ quantity: 5 }).expect(201);
    expect(r.body.codes).toHaveLength(5);
    for (const c of r.body.codes) expect(c).toMatch(/^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/);
    expect(new Set(r.body.codes).size).toBe(5);
    expect(r.body.faceValueKobo).toBe(SEASON);
    const stored = JSON.stringify((await env.pg.query("SELECT * FROM vouchers WHERE batch_id = $1", [r.body.batchId])).rows);
    for (const c of r.body.codes) {
      expect(stored).not.toContain(c);
      expect(stored).not.toContain(c.replace(/-/g, ""));
    }
    const list = await env.api().get(`/admin/voucher-batches/${r.body.batchId}/vouchers`).set(bearer(admin)).expect(200);
    expect(JSON.stringify(list.body)).not.toContain(r.body.codes[0].replace(/-/g, ""));
    expect(list.body.vouchers[0].hint).toMatch(/^\.\.\.[A-Z2-9]{4}$/);
    const batches = await env.api().get("/admin/voucher-batches").set(bearer(admin)).expect(200);
    expect(batches.body.batches.find((b: { id: string }) => b.id === r.body.batchId).counts).toEqual({ available: 5, sold: 0, redeemed: 0, void: 0 });
    expect((await audit("admin:vouchers:manage")).some((a) => a.target_id === r.body.batchId)).toBe(true);
  });

  it("only voucher managers can create batches, with sane sizes", async () => {
    const s = await student();
    await env.api().post("/admin/voucher-batches").set(bearer(s)).send({ name: "x y z", plan: "season", quantity: 1 }).expect(403);
    await batch({ quantity: 0 }).expect(400);
    await batch({ quantity: 5001 }).expect(400);
    await batch({ plan: "lifetime" }).expect(400);
    await batch({ resellerId: s.id }).expect(400); // not a reseller
  });

  it("a student redeems a Season voucher into a pass that runs to the end of the season (typed any way)", async () => {
    const s = await student();
    const r = await batch({ quantity: 1 }).expect(201);
    const typed = r.body.codes[0].toLowerCase().replace(/-/g, " ");
    const out = await redeem(s, typed).expect(200);
    expect(out.body).toMatchObject({ plan: "season", exam: "UTME" });
    expect(new Date(out.body.expiresAt).toISOString()).toBe(SEASON_END);
    expect((await me(s)).plan).toBe("season");
    const sub = (await env.pg.query<{ source: string }>("SELECT source FROM subscriptions WHERE user_id = $1", [s.id])).rows[0]!;
    expect(sub.source).toBe("voucher");
  });

  it("a Weekly voucher gives seven days", async () => {
    const s = await student();
    const r = await batch({ plan: "weekly", quantity: 1 }).expect(201);
    const out = await redeem(s, r.body.codes[0]).expect(200);
    expect(new Date(out.body.expiresAt).getTime() - env.clock.now().getTime()).toBe(7 * DAY);
    expect(r.body.faceValueKobo).toBe(WEEKLY);
  });

  it("each code works once, for one person", async () => {
    const [a, b] = [await student(), await student()];
    const r = await batch({ quantity: 1 }).expect(201);
    await redeem(a, r.body.codes[0]).expect(200);
    const again = await redeem(b, r.body.codes[0]).expect(409);
    expect(again.body.error).toBe("voucher_used");
    expect((await me(b)).plan).toBe("free");
    await redeem(a, r.body.codes[0]).expect(409);
  });

  it("two people redeeming the same code at the same moment: exactly one wins", async () => {
    const people = [await student(), await student(), await student()];
    const r = await batch({ quantity: 1 }).expect(201);
    const results = await Promise.all(people.map((p) => redeem(p, r.body.codes[0])));
    expect(results.map((x) => x.status).sort()).toEqual([200, 409, 409]);
  });

  it("wrong, malformed and cancelled codes all get the same plain answer", async () => {
    const s = await student();
    const r = await batch({ quantity: 2 }).expect(201);
    const first = await redeem(s, "AAAA-BBBB-CCCC").expect(404);
    expect(first.body.error).toBe("voucher_invalid");
    expect((await redeem(s, "short").expect(400)).body.error).toBe("validation_failed");
    expect((await redeem(s, "0000-0000-0000").expect(404)).body.error).toBe("voucher_invalid");
    const list = await env.api().get(`/admin/voucher-batches/${r.body.batchId}/vouchers`).set(bearer(admin)).expect(200);
    await env.api().post(`/admin/vouchers/${list.body.vouchers[0].id}/void`).set(bearer(admin)).send({ reason: "Printed wrongly" }).expect(200);
    const hints = list.body.vouchers.map((v: { hint: string }) => v.hint.slice(3));
    const voided = r.body.codes.find((c: string) => c.endsWith(hints[0]));
    expect((await redeem(s, voided).expect(404)).body.error).toBe("voucher_invalid");
  });

  it("guessing is throttled hard", async () => {
    const s = await student();
    let last = 0;
    for (let i = 0; i < 12 && last !== 429; i++) last = (await redeem(s, "ABCD-EFGH-JKMN")).status;
    expect(last).toBe(429);
  });

  it("expired codes are refused", async () => {
    const s = await student();
    const r = await batch({ quantity: 1, expiresOn: "2026-10-09" }).expect(201);
    env.clock.set(new Date("2026-10-09T22:00:00Z")); // 23:00 Lagos, still the last day
    await redeem(s, r.body.codes[0]).expect(200);
    const r2 = await batch({ quantity: 1, expiresOn: "2026-10-09" }).expect(201);
    env.clock.set(new Date("2026-10-09T23:30:00Z")); // 00:30 Lagos on the 10th
    const late = await redeem(await student(), r2.body.codes[0]).expect(410);
    expect(late.body.error).toBe("voucher_expired");
  });

  it("must match the exam; an open voucher needs an exam choice", async () => {
    const s = await student();
    const wass = await batch({ exam: "WASSCE", quantity: 1 }).expect(201);
    expect((await redeem(s, wass.body.codes[0], { exam: "UTME" }).expect(400)).body.error).toBe("voucher_wrong_exam");
    const open = await batch({ exam: undefined, quantity: 1 }).expect(201);
    expect((await redeem(s, open.body.codes[0]).expect(400)).body.error).toBe("exam_required");
    const ok = await redeem(s, open.body.codes[0], { exam: "WASSCE" }).expect(200);
    expect(ok.body.exam).toBe("WASSCE");
    expect((await me(s, "WASSCE")).plan).toBe("season");
    expect((await me(s, "UTME")).plan).toBe("free");
  });

  it("is not wasted on someone who already has a Season Pass: it stays valid for the next person", async () => {
    const [a, b] = [await student(), await student()];
    await buy(a, { plan: "season" });
    const r = await batch({ quantity: 1 }).expect(201);
    expect((await redeem(a, r.body.codes[0]).expect(409)).body.error).toBe("already_have_pass");
    await redeem(b, r.body.codes[0]).expect(200);
  });

  it("an admin cannot void a voucher that was already used", async () => {
    const s = await student();
    const r = await batch({ quantity: 1 }).expect(201);
    await redeem(s, r.body.codes[0]).expect(200);
    const list = await env.api().get(`/admin/voucher-batches/${r.body.batchId}/vouchers`).set(bearer(admin)).expect(200);
    await env.api().post(`/admin/vouchers/${list.body.vouchers[0].id}/void`).set(bearer(admin)).send({ reason: "too late" }).expect(409);
  });

  it("needs a login", async () => {
    await env.api().post("/billing/vouchers/redeem").send({ code: "ABCD-EFGH-JKMN" }).expect(401);
  });
});

describe("resellers and commission", () => {
  let reseller: Account;
  let other: Account;
  beforeAll(async () => {
    reseller = await makeStaff(env, "reseller", { nickname: "AgentOne" });
    other = await makeStaff(env, "reseller", { nickname: "AgentTwo" });
  });
  const batchFor = (r: Account, body: Record<string, unknown> = {}) => env.api().post("/admin/voucher-batches").set(bearer(admin)).send({ name: "Agent stock", plan: "season", exam: "UTME", quantity: 3, resellerId: r.id, ...body });
  const sold = (r: Account, code: string) => env.api().post("/reseller/vouchers/sold").set(bearer(r)).send({ code });
  const commission = (r: Account) => env.api().get("/reseller/commission").set(bearer(r)).expect(200);

  it("a reseller sees only their own stock, and marks codes sold to earn 20%", async () => {
    const mine = await batchFor(reseller).expect(201);
    const theirs = await batchFor(other).expect(201);
    const stock = await env.api().get("/reseller/vouchers").set(bearer(reseller)).expect(200);
    expect(stock.body.vouchers).toHaveLength(3);
    expect(stock.body.vouchers.every((v: { status: string }) => v.status === "available")).toBe(true);
    const r = await sold(reseller, mine.body.codes[0]).expect(200);
    expect(r.body).toMatchObject({ status: "sold", commissionKobo: 130_000 }); // 20% of N6,500
    const c = await commission(reseller);
    expect(c.body).toMatchObject({ basis: "sold", rate: 0.2, earnedKobo: 130_000, paidOutKobo: 0, balanceKobo: 130_000 });
    expect(c.body.period.vouchers).toBe(1);
    expect(c.body.byBatch).toEqual([{ batch: "Agent stock", vouchers: 1, commissionKobo: 130_000 }]);

    // somebody else's code looks exactly like a code that does not exist
    const steal = await sold(reseller, theirs.body.codes[0]).expect(404);
    expect(steal.body.error).toBe("voucher_invalid");
    expect((await sold(other, mine.body.codes[0]).expect(404)).body.error).toBe("voucher_invalid");
    expect((await commission(other)).body.earnedKobo).toBe(0);
    await sold(reseller, mine.body.codes[0]).expect(409); // no double counting
  });

  it("a sold code still redeems normally, and the commission is not paid twice", async () => {
    const b = await batchFor(reseller, { quantity: 1 }).expect(201);
    const before = (await commission(reseller)).body.earnedKobo;
    await sold(reseller, b.body.codes[0]).expect(200);
    await redeemAsNewStudent(b.body.codes[0]);
    expect((await commission(reseller)).body.earnedKobo).toBe(before + 130_000);
    const stock = await env.api().get("/reseller/vouchers").set(bearer(reseller)).expect(200);
    expect(stock.body.vouchers.filter((v: { status: string }) => v.status === "redeemed")).toHaveLength(1);
  });

  it("a code redeemed without being marked sold still earns the reseller their commission", async () => {
    const b = await batchFor(reseller, { quantity: 1 }).expect(201);
    const before = (await commission(reseller)).body.earnedKobo;
    await redeemAsNewStudent(b.body.codes[0]);
    expect((await commission(reseller)).body.earnedKobo).toBe(before + 130_000);
  });

  it("voiding a sold code takes its commission back", async () => {
    const b = await batchFor(reseller, { quantity: 1 }).expect(201);
    const before = (await commission(reseller)).body.earnedKobo;
    await sold(reseller, b.body.codes[0]).expect(200);
    const list = await env.api().get(`/admin/voucher-batches/${b.body.batchId}/vouchers`).set(bearer(admin)).expect(200);
    await env.api().post(`/admin/vouchers/${list.body.vouchers[0].id}/void`).set(bearer(admin)).send({ reason: "Reseller returned it" }).expect(200);
    expect((await commission(reseller)).body.earnedKobo).toBe(before);
  });

  it("commission is a snapshot: later rate changes do not rewrite what was earned", async () => {
    const b = await batchFor(reseller, { quantity: 2 }).expect(201);
    await sold(reseller, b.body.codes[0]).expect(200);
    const mid = (await commission(reseller)).body.earnedKobo;
    await env.api().put("/admin/billing/settings").set(bearer(admin)).send({ resellerCommissionRate: 0.1 }).expect(200);
    expect((await commission(reseller)).body.earnedKobo).toBe(mid);
    await sold(reseller, b.body.codes[1]).expect(200);
    expect((await commission(reseller)).body.earnedKobo).toBe(mid + 65_000);
    await env.api().put("/admin/billing/settings").set(bearer(admin)).send({ resellerCommissionRate: 0.2 }).expect(200);
  });

  it("can be configured to pay on redemption instead of on sale", async () => {
    await env.api().put("/admin/billing/settings").set(bearer(admin)).send({ commissionBasis: "redeemed" }).expect(200);
    const agent = await makeStaff(env, "reseller", { nickname: "AgentRedeem" });
    const b = await batchFor(agent, { quantity: 1, plan: "weekly" }).expect(201);
    expect((await sold(agent, b.body.codes[0]).expect(200)).body.commissionKobo).toBeNull();
    expect((await commission(agent)).body.earnedKobo).toBe(0);
    await redeemAsNewStudent(b.body.codes[0]);
    expect((await commission(agent)).body.earnedKobo).toBe(10_000);
    await env.api().put("/admin/billing/settings").set(bearer(admin)).send({ commissionBasis: "sold" }).expect(200);
  });

  it("commission can be reported for a date range (Lagos days)", async () => {
    const agent = await makeStaff(env, "reseller", { nickname: "AgentRange" });
    const b = await batchFor(agent, { quantity: 2, plan: "weekly" }).expect(201);
    await sold(agent, b.body.codes[0]).expect(200);
    env.clock.set(new Date("2026-10-20T09:00:00Z"));
    await sold(agent, b.body.codes[1]).expect(200);
    const all = await env.api().get(`/admin/commission/${agent.id}`).set(bearer(admin)).expect(200);
    expect(all.body.period.vouchers).toBe(2);
    const early = await env.api().get(`/admin/commission/${agent.id}?from=2026-10-01&to=2026-10-15`).set(bearer(admin)).expect(200);
    expect(early.body.period).toMatchObject({ vouchers: 1, commissionKobo: 10_000 });
    const late = await env.api().get(`/reseller/commission?from=2026-10-16&to=2026-10-31`).set(bearer(agent)).expect(200);
    expect(late.body.period).toMatchObject({ vouchers: 1, commissionKobo: 10_000 });
  });

  it("finance records payouts against the balance, and cannot overpay", async () => {
    const agent = await makeStaff(env, "reseller", { nickname: "AgentPaid" });
    const b = await batchFor(agent, { quantity: 2 }).expect(201);
    await sold(agent, b.body.codes[0]).expect(200);
    await sold(agent, b.body.codes[1]).expect(200);
    const pay = (amountKobo: number) => env.api().post("/admin/commission/payouts").set(bearer(admin)).send({ resellerId: agent.id, amountKobo, reference: "BANK-REF-1" });
    expect((await pay(100_000).expect(201)).body.balanceKobo).toBe(160_000);
    await pay(160_001).expect(400);
    await pay(160_000).expect(201);
    const c = await commission(agent);
    expect(c.body).toMatchObject({ earnedKobo: 260_000, paidOutKobo: 260_000, balanceKobo: 0 });
    const summary = await env.api().get("/admin/commission").set(bearer(admin)).expect(200);
    expect(summary.body.resellers.find((r: { reseller: { id: string } }) => r.reseller.id === agent.id).balanceKobo).toBe(0);
    expect((await audit("admin:vouchers:manage")).length).toBeGreaterThan(2);
  });

  it("keeps resellers away from everything else", async () => {
    const s = await student();
    await env.api().get("/reseller/vouchers").set(bearer(s)).expect(403);
    await env.api().get("/reseller/commission").set(bearer(s)).expect(403);
    await env.api().get("/admin/commission").set(bearer(reseller)).expect(403);
    await env.api().post("/admin/voucher-batches").set(bearer(reseller)).send({ name: "Self made", plan: "season", quantity: 5 }).expect(403);
    await env.api().get("/admin/payments").set(bearer(reseller)).expect(403);
    await env.api().get("/reports/prediction?exam=UTME").set(bearer(reseller)).expect(403);
    await env.api().post("/admin/commission/payouts").set(bearer(reseller)).send({ resellerId: reseller.id, amountKobo: 1 }).expect(403);
  });
});

// ------------------------------------------------------------------ school licences

describe("school licences and invoices", () => {
  let schoolId: string;
  let otherSchoolId: string;
  let schoolAdmin: Account;
  let otherAdmin: Account;

  const makeSchool = async (name: string) => (await env.pg.query<{ id: string }>("INSERT INTO schools (name, status) VALUES ($1,'active') RETURNING id", [name])).rows[0]!.id;
  const licence = (body: Record<string, unknown>) => env.api().post("/admin/licences").set(bearer(admin)).send({ schoolId, seats: 60, cycle: "year", periodStart: "2026-09-01", periodEnd: "2027-08-31", ...body });

  /** A student holding a seat, with the consent the school plan requires. */
  async function seatStudent(licenceId: string): Promise<Account> {
    const s = await student();
    const policy = (await env.pg.query<{ id: string }>("SELECT id FROM policy_versions WHERE kind = 'privacy' LIMIT 1")).rows[0]!.id;
    const consent = (await env.pg.query<{ id: string }>(
      "INSERT INTO consents (student_id, purpose, granted_by_type, granted_by_user_id, method, policy_version_id) VALUES ($1,'school_data_sharing','self',$1,'otp_sms',$2) RETURNING id",
      [s.id, policy],
    )).rows[0]!.id;
    await env.pg.query("INSERT INTO licence_seats (licence_id, student_id, consent_id) VALUES ($1,$2,$3)", [licenceId, s.id, consent]);
    return s;
  }

  beforeAll(async () => {
    schoolId = await makeSchool("Greenfield College");
    otherSchoolId = await makeSchool("Other College");
    schoolAdmin = await makeStaff(env, "school_admin", { schoolId, nickname: "GreenAdmin" });
    otherAdmin = await makeStaff(env, "school_admin", { schoolId: otherSchoolId, nickname: "OtherAdmin" });
  });

  it("creates a licence and an invoice for it; the licence gives no access until it is paid", async () => {
    const r = await licence({}).expect(201);
    expect(r.body).toMatchObject({ status: "pending", amountKobo: 60 * 300_000 });
    expect(r.body.invoice.number).toMatch(/^INV-2026-\d{6}$/);
    const seated = await seatStudent(r.body.licenceId);
    expect((await me(seated)).plan).toBe("free");

    await env.api().post(`/admin/invoices/${r.body.invoice.id}/mark-paid`).set(bearer(admin)).send({ method: "bank_transfer", reference: "TRF-001" }).expect(200);
    expect((await me(seated)).plan).toBe("school");
    expect(env.app.get(EntitlementService)).toBeTruthy();
    const ent = env.app.get(EntitlementService);
    expect(await ent.can(seated.id, "readiness_report", await examId())).toBe(true);
    const inv = (await env.api().get("/admin/invoices").set(bearer(admin))).body.invoices.find((i: { id: string }) => i.id === r.body.invoice.id);
    expect(inv).toMatchObject({ status: "paid", paidMethod: "bank_transfer", paidReference: "TRF-001", amountKobo: 18_000_000 });
    await env.api().post(`/admin/invoices/${r.body.invoice.id}/mark-paid`).set(bearer(admin)).send({ method: "cash" }).expect(409);
    expect((await audit("admin:schools:manage")).length).toBeGreaterThanOrEqual(2);
  });

  it("prices a term at a third of a year, and uses a custom price when given", async () => {
    const term = await licence({ cycle: "term", periodStart: "2026-09-01", periodEnd: "2026-12-18", seats: 90 }).expect(201);
    expect(term.body.amountKobo).toBe(90 * 100_000);
    const custom = await licence({ pricePerSeatKobo: 250_000, seats: 50 }).expect(201);
    expect(custom.body.amountKobo).toBe(50 * 250_000);
  });

  it("enforces the 50-student minimum unless a pilot waiver is recorded", async () => {
    const small = await licence({ seats: 49 }).expect(400);
    expect(small.body.error).toBe("seats_invalid");
    expect(small.body.message).toMatch(/at least 50/);
    await licence({ seats: 49, pilotWaiver: true }).expect(201);
    await licence({ seats: 50 }).expect(201);
    await licence({ seats: 0, pilotWaiver: true }).expect(400);
    await licence({ periodEnd: "2026-08-01" }).expect(400);
    await licence({ schoolId: "00000000-0000-4000-8000-000000000000" }).expect(404);
  });

  it("a pilot licence can be activated straight away without an invoice", async () => {
    const r = await licence({ seats: 20, pilotWaiver: true, activateNow: true }).expect(201);
    expect(r.body).toMatchObject({ status: "active", invoice: null });
    const seated = await seatStudent(r.body.licenceId);
    expect((await me(seated)).plan).toBe("school");
  });

  it("voiding an unpaid invoice cancels its pending licence", async () => {
    const r = await licence({}).expect(201);
    await env.api().post(`/admin/invoices/${r.body.invoice.id}/void`).set(bearer(admin)).send({ reason: "School changed its mind" }).expect(200);
    const l = (await env.api().get("/admin/licences").set(bearer(admin))).body.licences.find((x: { id: string }) => x.id === r.body.licenceId);
    expect(l.status).toBe("cancelled");
    await env.api().post(`/admin/invoices/${r.body.invoice.id}/mark-paid`).set(bearer(admin)).send({ method: "cash" }).expect(409);
  });

  it("a school admin sees only their own school's licences and invoices", async () => {
    await env.api().post("/admin/licences").set(bearer(admin)).send({ schoolId: otherSchoolId, seats: 55, cycle: "year", periodStart: "2026-09-01", periodEnd: "2027-08-31" }).expect(201);
    const mine = await env.api().get("/school/licences").set(bearer(schoolAdmin)).expect(200);
    expect(mine.body.licences.length).toBeGreaterThan(0);
    expect(mine.body.licences.every((l: { school: { id: string } }) => l.school.id === schoolId)).toBe(true);
    const theirs = await env.api().get("/school/invoices").set(bearer(otherAdmin)).expect(200);
    expect(theirs.body.invoices.every((i: { school: { id: string } }) => i.school.id === otherSchoolId)).toBe(true);
    const s = await student();
    await env.api().get("/school/licences").set(bearer(s)).expect(403);
    await env.api().get("/admin/licences").set(bearer(schoolAdmin)).expect(403);
    await env.api().post("/admin/licences").set(bearer(schoolAdmin)).send({ schoolId, seats: 60, cycle: "year", periodStart: "2026-09-01", periodEnd: "2027-08-31" }).expect(403);
    await env.api().post("/admin/invoices/00000000-0000-4000-8000-000000000000/mark-paid").set(bearer(schoolAdmin)).send({ method: "cash" }).expect(403);
  });

  it("serves an invoice PDF to its own school only", async () => {
    const r = await licence({}).expect(201);
    const f = await env.api().get(`/school/invoices/${r.body.invoice.id}/pdf`).set(bearer(schoolAdmin)).buffer(true).parse(binary as never).expect(200);
    expect((f.body as Buffer).subarray(0, 5).toString()).toBe("%PDF-");
    expect(f.headers["content-disposition"]).toContain(r.body.invoice.number);
    await env.api().get(`/school/invoices/${r.body.invoice.id}/pdf`).set(bearer(otherAdmin)).expect(404);
  });

  it("can be paid by card link: the webhook marks the invoice paid and activates the licence", async () => {
    const r = await licence({ seats: 50 }).expect(201);
    const seated = await seatStudent(r.body.licenceId);
    const link = await env.api().post(`/school/invoices/${r.body.invoice.id}/pay`).set(bearer(schoolAdmin)).expect(201);
    expect(link.body).toMatchObject({ status: "pending", amountKobo: 50 * 300_000 });
    expect(link.body.checkoutUrl).toContain("checkout.paystack.test");
    await env.api().post(`/school/invoices/${r.body.invoice.id}/pay`).set(bearer(otherAdmin)).expect(404);

    // a short payment does not settle it
    env.providers.pay(link.body.reference, { amountKobo: 1_000_000 });
    const short = await hook(env.providers.paystackHook(link.body.reference)).expect(200);
    expect(short.body.outcome).toBe("amount_mismatch");
    expect((await me(seated)).plan).toBe("free");

    // a new link for the full amount does
    const link2 = await env.api().post(`/school/invoices/${r.body.invoice.id}/pay`).set(bearer(schoolAdmin)).expect(201);
    env.providers.pay(link2.body.reference);
    const ok = await hook(env.providers.paystackHook(link2.body.reference)).expect(200);
    expect(ok.body.outcome).toBe("granted");
    expect((await me(seated)).plan).toBe("school");
    const inv = (await env.api().get("/school/invoices").set(bearer(schoolAdmin))).body.invoices.find((i: { id: string }) => i.id === r.body.invoice.id);
    expect(inv).toMatchObject({ status: "paid", paidMethod: "card_link", paidReference: link2.body.reference });
    await env.api().post(`/school/invoices/${r.body.invoice.id}/pay`).set(bearer(schoolAdmin)).expect(409);

    // the payer gets a receipt for it
    const receipt = await env.api().get(`/billing/payments/${link2.body.reference}/receipt`).set(bearer(schoolAdmin)).expect(200);
    expect(receipt.body.lines[0].label).toContain("School licence invoice");
    expect(receipt.body.totalKobo).toBe(15_000_000);
  });

  it("every licence action is audited with who did it", async () => {
    const rows = await env.pg.query<{ actor_role: string }>("SELECT actor_role FROM audit_log WHERE permission IN ('admin:schools:manage','school:licence:manage')");
    expect(rows.rows.length).toBeGreaterThan(5);
    expect(new Set(rows.rows.map((r) => r.actor_role))).toEqual(new Set(["platform_admin", "school_admin"]));
  });
});
