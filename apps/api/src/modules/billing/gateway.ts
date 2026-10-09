import { GatewayName, Kobo, WebhookEvent, parseFlutterwaveEvent, parsePaystackEvent, verifyFlutterwaveHash, verifyPaystackSignature } from "@a1/core";

/**
 * Payment gateways behind one interface. Only the HTTP transport is injectable (`fetchFn`), so tests run
 * the real Paystack/Flutterwave classes against a scripted fake of the provider's API, including the real
 * signature checks.
 */

export interface GatewayInit {
  reference: string;
  amountKobo: Kobo;
  email: string;
  callbackUrl: string;
  metadata: Record<string, string>;
}

export interface GatewayVerification {
  status: "success" | "failed" | "pending" | "not_found";
  amountKobo?: Kobo;
  currency?: string;
  providerId?: string;
}

export interface PaymentGateway {
  readonly name: GatewayName;
  /** Flutterwave's webhook is only a shared secret, so we re-check the transaction with its API before acting. */
  readonly reverifyWebhooks: boolean;
  initialize(i: GatewayInit): Promise<{ checkoutUrl: string }>;
  verify(reference: string): Promise<GatewayVerification>;
  refund(i: { reference: string; providerId?: string; amountKobo: Kobo; reason: string }): Promise<{ providerRef: string }>;
  verifyWebhook(rawBody: Buffer | string, headers: Record<string, string | string[] | undefined>): boolean;
  parseWebhook(body: unknown): WebhookEvent | null;
}
export const GATEWAYS = Symbol("GATEWAYS");
export type GatewayMap = Partial<Record<GatewayName, PaymentGateway>>;

export type FetchFn = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

const header = (h: Record<string, string | string[] | undefined>, name: string) => {
  const v = h[name] ?? h[name.toLowerCase()];
  return Array.isArray(v) ? v[0] : v;
};

export class GatewayError extends Error {
  constructor(message: string, public readonly status?: number) {
    super(message);
  }
}

async function call<T>(fetchFn: FetchFn, url: string, init: { method: string; headers: Record<string, string>; body?: unknown }): Promise<{ status: number; body: T }> {
  const res = await fetchFn(url, {
    method: init.method,
    headers: { "Content-Type": "application/json", ...init.headers },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    signal: AbortSignal.timeout(15_000),
  });
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return { status: res.status, body: body as T };
}

// ------------------------------------------------------------ Paystack

export class PaystackGateway implements PaymentGateway {
  readonly name = "paystack" as const;
  readonly reverifyWebhooks = false;
  constructor(private secretKey: string, private fetchFn: FetchFn = fetch as never, private baseUrl = "https://api.paystack.co") {}

  private auth = () => ({ Authorization: `Bearer ${this.secretKey}` });

  async initialize(i: GatewayInit) {
    const r = await call<{ status?: boolean; data?: { authorization_url?: string } }>(this.fetchFn, `${this.baseUrl}/transaction/initialize`, {
      method: "POST",
      headers: this.auth(),
      body: { email: i.email, amount: i.amountKobo, currency: "NGN", reference: i.reference, callback_url: i.callbackUrl, metadata: i.metadata },
    });
    const url = r.body?.data?.authorization_url;
    if (r.status >= 300 || !r.body?.status || !url) throw new GatewayError("Paystack could not start the payment", r.status);
    return { checkoutUrl: url };
  }

  async verify(reference: string): Promise<GatewayVerification> {
    const r = await call<{ status?: boolean; data?: { status?: string; amount?: number; currency?: string; id?: number | string } }>(this.fetchFn, `${this.baseUrl}/transaction/verify/${encodeURIComponent(reference)}`, { method: "GET", headers: this.auth() });
    if (r.status === 404) return { status: "not_found" };
    if (r.status >= 300 || !r.body?.data) throw new GatewayError("Paystack verify failed", r.status);
    const d = r.body.data;
    const status = d.status === "success" ? "success" : d.status === "failed" || d.status === "abandoned" || d.status === "reversed" ? "failed" : "pending";
    return { status, amountKobo: d.amount, currency: d.currency?.toUpperCase(), providerId: d.id === undefined ? undefined : String(d.id) };
  }

  async refund(i: { reference: string; amountKobo: Kobo; reason: string }) {
    const r = await call<{ status?: boolean; data?: { id?: number | string } }>(this.fetchFn, `${this.baseUrl}/refund`, {
      method: "POST",
      headers: this.auth(),
      body: { transaction: i.reference, amount: i.amountKobo, currency: "NGN", customer_note: i.reason, merchant_note: i.reason },
    });
    if (r.status >= 300 || !r.body?.status) throw new GatewayError("Paystack refused the refund", r.status);
    return { providerRef: String(r.body.data?.id ?? i.reference) };
  }

  verifyWebhook(rawBody: Buffer | string, headers: Record<string, string | string[] | undefined>) {
    return verifyPaystackSignature(rawBody, header(headers, "x-paystack-signature"), this.secretKey);
  }
  parseWebhook(body: unknown) {
    return parsePaystackEvent(body);
  }
}

// ------------------------------------------------------------ Flutterwave

export class FlutterwaveGateway implements PaymentGateway {
  readonly name = "flutterwave" as const;
  readonly reverifyWebhooks = true;
  constructor(private secretKey: string, private secretHash: string, private fetchFn: FetchFn = fetch as never, private baseUrl = "https://api.flutterwave.com/v3") {}

  private auth = () => ({ Authorization: `Bearer ${this.secretKey}` });

  async initialize(i: GatewayInit) {
    const r = await call<{ status?: string; data?: { link?: string } }>(this.fetchFn, `${this.baseUrl}/payments`, {
      method: "POST",
      headers: this.auth(),
      body: { tx_ref: i.reference, amount: i.amountKobo / 100, currency: "NGN", redirect_url: i.callbackUrl, customer: { email: i.email }, meta: i.metadata },
    });
    const url = r.body?.data?.link;
    if (r.status >= 300 || r.body?.status !== "success" || !url) throw new GatewayError("Flutterwave could not start the payment", r.status);
    return { checkoutUrl: url };
  }

  async verify(reference: string): Promise<GatewayVerification> {
    const r = await call<{ status?: string; data?: { id?: number; status?: string; amount?: number; currency?: string } }>(this.fetchFn, `${this.baseUrl}/transactions/verify_by_reference?tx_ref=${encodeURIComponent(reference)}`, { method: "GET", headers: this.auth() });
    if (r.status === 404 || (r.status < 300 && !r.body?.data)) return { status: "not_found" };
    if (r.status >= 300) throw new GatewayError("Flutterwave verify failed", r.status);
    const d = r.body.data!;
    const s = (d.status ?? "").toLowerCase();
    return {
      status: s === "successful" ? "success" : s === "failed" || s === "cancelled" ? "failed" : "pending",
      amountKobo: typeof d.amount === "number" ? Math.round(d.amount * 100) : undefined,
      currency: d.currency?.toUpperCase(),
      providerId: d.id === undefined ? undefined : String(d.id),
    };
  }

  async refund(i: { reference: string; providerId?: string; amountKobo: Kobo }) {
    if (!i.providerId) throw new GatewayError("No Flutterwave transaction id on record; refund it from the Flutterwave dashboard and record it manually");
    const r = await call<{ status?: string; data?: { id?: number } }>(this.fetchFn, `${this.baseUrl}/transactions/${encodeURIComponent(i.providerId)}/refund`, {
      method: "POST",
      headers: this.auth(),
      body: { amount: i.amountKobo / 100 },
    });
    if (r.status >= 300 || r.body?.status !== "success") throw new GatewayError("Flutterwave refused the refund", r.status);
    return { providerRef: String(r.body.data?.id ?? i.reference) };
  }

  verifyWebhook(_raw: Buffer | string, headers: Record<string, string | string[] | undefined>) {
    return verifyFlutterwaveHash(header(headers, "verif-hash"), this.secretHash);
  }
  parseWebhook(body: unknown) {
    return parseFlutterwaveEvent(body);
  }
}
