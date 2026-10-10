#!/usr/bin/env node
/**
 * Talks to the real Paystack (or Flutterwave) test API when keys are present.
 * The product tests already cover both gateways against scripted fakes.
 * This script is the extra check before a staging launch: it proves the key,
 * base URL and TLS path work. It never creates a live charge.
 *
 *   PAYSTACK_SECRET_KEY=sk_test_... node scripts/payment-sandbox.mjs
 */
const paystack = process.env.PAYSTACK_SECRET_KEY ?? "";
const flutterwave = process.env.FLUTTERWAVE_SECRET_KEY ?? "";

if (!paystack && !flutterwave) {
  console.log("No PAYSTACK_SECRET_KEY or FLUTTERWAVE_SECRET_KEY in the environment.");
  console.log("Put test keys in .env (never live keys). The suite still covers both gateways with fakes.");
  process.exit(0);
}

if (paystack && !paystack.startsWith("sk_test_")) {
  console.error("Refusing to call Paystack: the key is not a test key (sk_test_…).");
  process.exit(1);
}

async function pingPaystack() {
  const res = await fetch("https://api.paystack.co/bank?country=nigeria&perPage=1", {
    headers: { Authorization: `Bearer ${paystack}` },
  });
  if (!res.ok) throw new Error(`Paystack ${res.status}: ${await res.text()}`);
  const body = await res.json();
  if (!body.status) throw new Error("Paystack answered but status was not true");
  console.log("Paystack test key works (listed Nigerian banks).");
}

async function pingFlutterwave() {
  const res = await fetch("https://api.flutterwave.com/v3/banks/NG", {
    headers: { Authorization: `Bearer ${flutterwave}` },
  });
  if (!res.ok) throw new Error(`Flutterwave ${res.status}: ${await res.text()}`);
  console.log("Flutterwave key works (listed Nigerian banks).");
}

try {
  if (paystack) await pingPaystack();
  if (flutterwave) await pingFlutterwave();
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
}
