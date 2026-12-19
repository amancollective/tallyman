// Reads Stripe webhooks: checks they really come from Stripe, and pulls out the
// few fields Tallyman needs. No Stripe library and no Stripe API key: Tallyman
// only listens.
import crypto from 'node:crypto';

export class SignatureError extends Error {}

/**
 * Checks the Stripe-Signature header against the raw body, as Stripe describes:
 * HMAC-SHA256 of "<t>.<body>" with the endpoint's signing secret.
 * Refuses events more than `tolerance` seconds old, so a captured event can't be replayed later.
 */
export function verify(rawBody, header, secret, { tolerance = 300, now = Date.now() } = {}) {
  if (!secret) throw new SignatureError('STRIPE_WEBHOOK_SECRET isn\'t set.');
  const parts = String(header ?? '').split(',').map((p) => p.trim().split('='));
  const t = Number(parts.find(([k]) => k === 't')?.[1]);
  const sigs = parts.filter(([k]) => k === 'v1').map(([, v]) => v);
  if (!t || !sigs.length) throw new SignatureError('The Stripe-Signature header is missing or malformed.');
  const want = crypto.createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex');
  const ok = sigs.some((s) => s.length === want.length && crypto.timingSafeEqual(Buffer.from(s), Buffer.from(want)));
  if (!ok) throw new SignatureError('The signature doesn\'t match. Check STRIPE_WEBHOOK_SECRET.');
  if (Math.abs(now / 1000 - t) > tolerance) throw new SignatureError('The event is too old.');
  return JSON.parse(rawBody);
}

/** Signs a body the way Stripe does. Used by the tests and the local example. */
export function sign(rawBody, secret, t = Math.floor(Date.now() / 1000)) {
  return `t=${t},v1=${crypto.createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex')}`;
}

const id = (v) => (typeof v === 'string' ? v : v && typeof v === 'object' ? v.id ?? null : null);

/** The coupon and promotion code IDs on an invoice, across Stripe API versions. */
export function discountIds(invoice) {
  const out = new Set();
  const add = (d) => {
    if (!d) return;
    if (typeof d === 'string') { out.add(d); return; }
    if (d.promotion_code) out.add(id(d.promotion_code));
    if (d.coupon) out.add(id(d.coupon));
    if (d.source?.coupon) out.add(id(d.source.coupon));
  };
  add(invoice.discount);
  for (const d of invoice.discounts ?? []) add(d);
  for (const d of invoice.total_discount_amounts ?? []) add(d.discount);
  out.delete(null);
  return [...out];
}

/** The charge and payment intent IDs an invoice was paid with, so refunds can be matched to it. */
export function paymentIds(invoice) {
  const out = new Set([id(invoice.charge), id(invoice.payment_intent)]);
  for (const p of invoice.payments?.data ?? []) { out.add(id(p.payment?.payment_intent)); out.add(id(p.payment?.charge)); }
  out.delete(null);
  return [...out];
}

/** What Tallyman needs from a paid invoice. Amounts are in the currency's smallest unit (cents). */
export function readInvoice(invoice) {
  const tax = (invoice.total_taxes ?? []).reduce((a, t) => a + (t.amount ?? 0), 0) || invoice.tax || 0;
  return {
    invoice: invoice.id,
    customer: id(invoice.customer),
    amount: Math.max(0, (invoice.amount_paid ?? 0) - tax),
    currency: String(invoice.currency ?? 'usd').toLowerCase(),
    created: (invoice.status_transitions?.paid_at ?? invoice.created ?? 0) * 1000,
    description: invoice.lines?.data?.[0]?.description ?? '',
    discounts: discountIds(invoice),
    payments: paymentIds(invoice),
  };
}

/** What Tallyman needs from a refunded charge. */
export function readRefund(charge) {
  return {
    charge: charge.id,
    paymentIntent: id(charge.payment_intent),
    invoice: id(charge.invoice),
    customer: id(charge.customer),
    amount: charge.amount ?? 0,
    refunded: charge.amount_refunded ?? 0,
  };
}
