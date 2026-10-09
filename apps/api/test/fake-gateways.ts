import { createHmac } from "node:crypto";
import { FetchFn } from "../src/modules/billing/gateway";

export const PAYSTACK_SECRET = "sk_test_paystack_secret_value";
export const FLW_SECRET = "FLWSECK_TEST-secret";
export const FLW_HASH = "flw-secret-hash-value";

interface Tx {
  gateway: "paystack" | "flutterwave";
  reference: string;
  amountKobo: number;
  status: "pending" | "success" | "failed";
  id: number;
  refunded: number;
}

/**
 * A scripted stand-in for the Paystack and Flutterwave HTTP APIs. The real gateway classes run against it,
 * so URL building, request bodies, response parsing and the signature checks are all exercised.
 */
export class FakeProviders {
  txs = new Map<string, Tx>();
  refundCalls: { gateway: string; reference: string; amountKobo: number }[] = [];
  initCalls: { gateway: string; reference: string; amountKobo: number; email: string; callbackUrl: string }[] = [];
  down = false;
  failRefunds = false;
  private nextId = 4_000_000;

  fetch: FetchFn = async (url, init) => {
    const res = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body });
    if (this.down) return res(503, { message: "down" });
    const body = init.body ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    const auth = init.headers.Authorization;

    // ---- Paystack
    if (url.startsWith("https://api.paystack.co")) {
      if (auth !== `Bearer ${PAYSTACK_SECRET}`) return res(401, { status: false });
      const path = url.slice("https://api.paystack.co".length);
      if (path === "/transaction/initialize") {
        const reference = String(body.reference);
        const amountKobo = Number(body.amount);
        if (body.currency !== "NGN" || !Number.isInteger(amountKobo)) return res(400, { status: false });
        this.txs.set(reference, { gateway: "paystack", reference, amountKobo, status: "pending", id: ++this.nextId, refunded: 0 });
        this.initCalls.push({ gateway: "paystack", reference, amountKobo, email: String(body.email), callbackUrl: String(body.callback_url) });
        return res(200, { status: true, data: { authorization_url: `https://checkout.paystack.test/${reference}`, reference } });
      }
      const verify = /^\/transaction\/verify\/(.+)$/.exec(path);
      if (verify) {
        const tx = this.txs.get(decodeURIComponent(verify[1]!));
        if (!tx) return res(404, { status: false });
        return res(200, { status: true, data: { status: tx.status, amount: tx.amountKobo, currency: "NGN", id: tx.id } });
      }
      if (path === "/refund") {
        const tx = this.txs.get(String(body.transaction));
        if (this.failRefunds || !tx || tx.status !== "success") return res(400, { status: false });
        tx.refunded += Number(body.amount);
        this.refundCalls.push({ gateway: "paystack", reference: tx.reference, amountKobo: Number(body.amount) });
        return res(200, { status: true, data: { id: 900 + this.refundCalls.length } });
      }
    }

    // ---- Flutterwave
    if (url.startsWith("https://api.flutterwave.com/v3")) {
      if (auth !== `Bearer ${FLW_SECRET}`) return res(401, { status: "error" });
      const path = url.slice("https://api.flutterwave.com/v3".length);
      if (path === "/payments") {
        const reference = String(body.tx_ref);
        const amountKobo = Math.round(Number(body.amount) * 100);
        this.txs.set(reference, { gateway: "flutterwave", reference, amountKobo, status: "pending", id: ++this.nextId, refunded: 0 });
        this.initCalls.push({ gateway: "flutterwave", reference, amountKobo, email: String((body.customer as { email: string }).email), callbackUrl: String(body.redirect_url) });
        return res(200, { status: "success", data: { link: `https://checkout.flutterwave.test/${reference}` } });
      }
      const verify = /^\/transactions\/verify_by_reference\?tx_ref=(.+)$/.exec(path);
      if (verify) {
        const tx = this.txs.get(decodeURIComponent(verify[1]!));
        if (!tx) return res(200, { status: "error", data: null });
        return res(200, { status: "success", data: { id: tx.id, status: tx.status === "success" ? "successful" : tx.status, amount: tx.amountKobo / 100, currency: "NGN", tx_ref: tx.reference } });
      }
      const refund = /^\/transactions\/(\d+)\/refund$/.exec(path);
      if (refund) {
        const tx = [...this.txs.values()].find((t) => String(t.id) === refund[1]);
        if (this.failRefunds || !tx || tx.status !== "success") return res(400, { status: "error" });
        tx.refunded += Math.round(Number(body.amount) * 100);
        this.refundCalls.push({ gateway: "flutterwave", reference: tx.reference, amountKobo: Math.round(Number(body.amount) * 100) });
        return res(200, { status: "success", data: { id: 800 + this.refundCalls.length } });
      }
    }
    return res(404, {});
  };

  /** The customer paid on the provider's page. */
  pay(reference: string, over: { amountKobo?: number } = {}) {
    const tx = this.txs.get(reference);
    if (!tx) throw new Error(`No transaction ${reference}`);
    tx.status = "success";
    if (over.amountKobo !== undefined) tx.amountKobo = over.amountKobo;
    return tx;
  }
  fail(reference: string) {
    this.txs.get(reference)!.status = "failed";
  }

  /** A signed Paystack webhook delivery for a transaction: the exact bytes and headers to send. */
  paystackHook(reference: string, o: { event?: "charge.success" | "charge.failed"; amountKobo?: number; id?: number; secret?: string } = {}) {
    const tx = this.txs.get(reference);
    const raw = JSON.stringify({
      event: o.event ?? "charge.success",
      data: { id: o.id ?? tx?.id ?? 1, reference, amount: o.amountKobo ?? tx?.amountKobo ?? 0, currency: "NGN", status: (o.event ?? "charge.success") === "charge.success" ? "success" : "failed" },
    });
    return { raw, headers: { "x-paystack-signature": createHmac("sha512", o.secret ?? PAYSTACK_SECRET).update(raw).digest("hex"), "content-type": "application/json" } };
  }

  flutterwaveHook(reference: string, o: { status?: "successful" | "failed"; amountKobo?: number; hash?: string } = {}) {
    const tx = this.txs.get(reference);
    const raw = JSON.stringify({
      event: "charge.completed",
      data: { id: tx?.id ?? 1, tx_ref: reference, amount: (o.amountKobo ?? tx?.amountKobo ?? 0) / 100, currency: "NGN", status: o.status ?? "successful" },
    });
    return { raw, headers: { "verif-hash": o.hash ?? FLW_HASH, "content-type": "application/json" } };
  }
}
