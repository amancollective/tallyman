// The ledger: partners, referrals, commissions and payouts, and the rules that
// turn Stripe payments into commissions. Everything lives in one JSON file,
// written whole each time (data/tallyman.json).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export class InputError extends Error {}

const DAY = 86400e3;
export const newId = (n = 6) => crypto.randomBytes(n).toString('hex');
export const newToken = () => crypto.randomBytes(24).toString('base64url');
const text = (v, max) => String(v ?? '').trim().slice(0, max);
const CODE = /^[a-z0-9][a-z0-9_-]{1,39}$/;

export const DEFAULT_SETTINGS = {
  program: 'Partner program',
  siteUrl: '',
  param: 'ref',
  rate: 20,          // percent of each payment
  months: 12,        // months of payments a referral earns on; 0 means for as long as they pay
  holdDays: 30,      // days before a commission can be paid, so refunds can come in first
  cookieDays: 60,    // days a referral link is remembered on the visitor's browser
  minPayout: 5000,   // smallest payout, in cents
  openSignup: false, // whether people can apply to be partners on the partner page
};

export function checkSettings(input, old = DEFAULT_SETTINGS) {
  const s = { ...old };
  const num = (k, min, max) => {
    if (input[k] === undefined) return;
    const n = Number(input[k]);
    if (!Number.isFinite(n) || n < min || n > max) throw new InputError(`${k} should be between ${min} and ${max}.`);
    s[k] = k === 'rate' ? Math.round(n * 100) / 100 : Math.round(n);
  };
  if (input.program !== undefined) s.program = text(input.program, 80) || DEFAULT_SETTINGS.program;
  if (input.siteUrl !== undefined) {
    const u = text(input.siteUrl, 300);
    if (u && !/^https?:\/\/[^\s/?#]+[^\s]*$/i.test(u)) throw new InputError('Your website address should start with https://');
    s.siteUrl = u.replace(/\/+$/, '');
  }
  if (input.param !== undefined) {
    if (!/^[a-z][a-z0-9_]{0,19}$/i.test(String(input.param))) throw new InputError('The link parameter should be a short word, like ref or via.');
    s.param = String(input.param);
  }
  num('rate', 0, 100); num('months', 0, 120); num('holdDays', 0, 365); num('cookieDays', 1, 365); num('minPayout', 0, 10_000_000);
  if (input.openSignup !== undefined) s.openSignup = Boolean(input.openSignup);
  return s;
}

export function checkPartner(input, old = {}, taken = () => false) {
  const name = text(input.name ?? old.name, 120);
  const email = text(input.email ?? old.email, 254);
  const code = text(input.code ?? old.code ?? name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, ''), 40).toLowerCase();
  const rate = input.rate === undefined ? old.rate ?? null : input.rate === null || input.rate === '' ? null : Number(input.rate);
  const coupons = (Array.isArray(input.coupons) ? input.coupons : old.coupons ?? []).map((c) => text(c, 100)).filter(Boolean).slice(0, 20);
  const status = input.status ?? old.status ?? 'active';
  const problems = [];
  if (!name) problems.push('Add the partner\'s name.');
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) problems.push('That email doesn\'t look right.');
  if (!CODE.test(code)) problems.push('The link code should be 2 to 40 lower-case letters, digits, - or _.');
  else if (taken(code)) problems.push(`The code "${code}" is already used by another partner.`);
  if (rate !== null && !(Number.isFinite(rate) && rate >= 0 && rate <= 100)) problems.push('A partner\'s rate should be between 0 and 100 percent.');
  if (!['active', 'paused', 'pending'].includes(status)) problems.push('Unknown status.');
  if (problems.length) throw new InputError(problems.join(' '));
  return {
    id: old.id ?? newId(),
    token: old.token ?? newToken(),
    createdAt: old.createdAt ?? new Date().toISOString(),
    name, email, code, rate, coupons, status,
    note: text(input.note ?? old.note, 1000),
    payoutDetails: text(input.payoutDetails ?? old.payoutDetails, 500),
  };
}

export class Ledger {
  constructor(dir, { now = () => Date.now() } = {}) {
    this.file = path.join(dir, 'tallyman.json');
    this.now = now;
    fs.mkdirSync(dir, { recursive: true });
    let d;
    try { d = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch (e) {
      if (e.code !== 'ENOENT') throw new Error(`Tallyman couldn't read ${this.file}: ${e.message}`);
      d = {};
    }
    this.d = { settings: { ...DEFAULT_SETTINGS, ...d.settings }, partners: d.partners ?? [], referrals: d.referrals ?? [], commissions: d.commissions ?? [], payouts: d.payouts ?? [], clicks: d.clicks ?? {}, events: d.events ?? [] };
  }

  save() {
    const tmp = `${this.file}.${process.pid}.${newId(3)}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.d));
    fs.renameSync(tmp, this.file);
  }

  get settings() { return this.d.settings; }
  setSettings(input) { this.d.settings = checkSettings(input, this.d.settings); this.save(); return this.d.settings; }

  // ---------- partners ----------
  partner(id) { return this.d.partners.find((p) => p.id === id) ?? null; }
  byCode(code) { return this.d.partners.find((p) => p.code === String(code ?? '').toLowerCase()) ?? null; }
  byToken(token) { return token ? this.d.partners.find((p) => p.token === token) ?? null : null; }
  addPartner(input) {
    if (this.d.partners.length >= 10000) throw new InputError('Tallyman holds up to 10,000 partners.');
    const p = checkPartner(input, {}, (c) => Boolean(this.byCode(c)));
    this.d.partners.push(p);
    this.save();
    return p;
  }
  updatePartner(id, input) {
    const i = this.d.partners.findIndex((p) => p.id === id);
    if (i < 0) throw new InputError('No such partner.');
    this.d.partners[i] = checkPartner(input, this.d.partners[i], (c) => this.d.partners.some((p) => p.code === c && p.id !== id));
    this.save();
    return this.d.partners[i];
  }
  newLink(id) {
    const p = this.partner(id);
    if (!p) throw new InputError('No such partner.');
    p.token = newToken();
    this.save();
    return p;
  }
  removePartner(id) {
    if (this.d.commissions.some((c) => c.partnerId === id)) throw new InputError('This partner has commissions, so they can\'t be deleted. Pause them instead.');
    this.d.partners = this.d.partners.filter((p) => p.id !== id);
    this.d.referrals = this.d.referrals.filter((r) => r.partnerId !== id);
    delete this.d.clicks[id];
    this.save();
  }

  click(code, day = new Date(this.now()).toISOString().slice(0, 10)) {
    const p = this.byCode(code);
    if (!p || p.status !== 'active') return false;
    const c = (this.d.clicks[p.id] ??= {});
    c[day] = (c[day] ?? 0) + 1;
    const days = Object.keys(c).sort();
    for (const k of days.slice(0, Math.max(0, days.length - 400))) delete c[k];
    this.save();
    return true;
  }

  // ---------- referrals ----------
  referral(customer) { return this.d.referrals.find((r) => r.customer === customer) ?? null; }
  /** Credits a Stripe customer to a partner. The first partner to claim a customer keeps them. */
  refer(customer, code, source) {
    if (!/^cus_[A-Za-z0-9]{6,}$/.test(String(customer ?? ''))) return { ok: false, reason: 'not a Stripe customer ID' };
    const p = this.byCode(code);
    if (!p) return { ok: false, reason: 'no partner with that code' };
    if (p.status !== 'active') return { ok: false, reason: 'that partner is not active' };
    const old = this.referral(customer);
    if (old) return { ok: old.partnerId === p.id, reason: old.partnerId === p.id ? 'already credited' : 'already credited to another partner', referral: old };
    const r = { customer, partnerId: p.id, source, at: new Date(this.now()).toISOString() };
    this.d.referrals.push(r);
    this.save();
    return { ok: true, referral: r };
  }

  /** Stripe sends some events more than once. True the first time an event ID is seen. */
  firstTime(eventId) {
    if (this.d.events.includes(eventId)) return false;
    this.d.events.push(eventId);
    if (this.d.events.length > 50000) this.d.events.splice(0, this.d.events.length - 50000);
    return true;
  }

  // ---------- commissions ----------
  rateFor(p) { return p.rate ?? this.d.settings.rate; }

  /** Records the commission on a paid invoice, if the customer was referred. Returns it, or null. */
  invoicePaid(inv) {
    if (!inv.invoice || !inv.customer) return null;
    if (this.d.commissions.some((c) => c.invoice === inv.invoice && c.kind === 'payment')) return null;
    let ref = this.referral(inv.customer);
    if (!ref) {
      // A coupon or promotion code that belongs to a partner credits the customer to them.
      const p = this.d.partners.find((x) => x.status === 'active' && x.coupons.some((c) => inv.discounts.includes(c)));
      if (p) ref = this.refer(inv.customer, p.code, 'coupon').referral ?? null;
    }
    if (!ref) return null;
    const p = this.partner(ref.partnerId);
    if (!p || inv.amount <= 0) return null;
    const s = this.d.settings;
    const paidAt = inv.created || this.now();
    if (s.months > 0) {
      const end = new Date(ref.at);
      end.setUTCMonth(end.getUTCMonth() + s.months);
      if (paidAt > end.getTime()) return null;
    }
    const rate = this.rateFor(p);
    const c = {
      id: newId(), kind: 'payment', partnerId: p.id, customer: inv.customer, invoice: inv.invoice, payments: inv.payments,
      base: inv.amount, currency: inv.currency, rate, amount: Math.round((inv.amount * rate) / 100),
      description: String(inv.description ?? '').slice(0, 200), at: new Date(paidAt).toISOString(),
      availableAt: new Date(paidAt + s.holdDays * DAY).toISOString(), payoutId: null,
    };
    this.d.commissions.push(c);
    this.save();
    return c;
  }

  /**
   * Takes back commission when a payment is refunded, in proportion to the refund.
   * Stripe reports the total refunded so far, so only the new part is taken back.
   */
  refunded(ref) {
    const pay = this.d.commissions.find((c) => c.kind === 'payment' && (
      (ref.invoice && c.invoice === ref.invoice) || c.payments?.includes(ref.charge) || (ref.paymentIntent && c.payments?.includes(ref.paymentIntent))));
    if (!pay || !ref.amount) return null;
    const share = Math.min(1, ref.refunded / ref.amount);
    const shouldBe = -Math.round(pay.amount * share);
    const already = this.d.commissions.filter((c) => c.kind === 'refund' && c.of === pay.id).reduce((a, c) => a + c.amount, 0);
    const delta = shouldBe - already;
    if (delta >= 0) return null;
    const at = this.now();
    const c = {
      id: newId(), kind: 'refund', of: pay.id, partnerId: pay.partnerId, customer: pay.customer, invoice: pay.invoice,
      base: pay.amount ? Math.round((delta / pay.amount) * pay.base) : 0, currency: pay.currency, rate: pay.rate, amount: delta,
      description: 'Refund', at: new Date(at).toISOString(), availableAt: new Date(at).toISOString(), payoutId: null,
    };
    this.d.commissions.push(c);
    this.save();
    return c;
  }

  /** Cancels a commission by hand, with a reason. Adds an opposite entry rather than deleting. */
  reverse(id, reason) {
    const c = this.d.commissions.find((x) => x.id === id);
    if (!c) throw new InputError('No such commission.');
    if (c.kind !== 'payment') throw new InputError('Only payments can be reversed.');
    const taken = this.d.commissions.filter((x) => x.of === c.id).reduce((a, x) => a + x.amount, 0);
    const left = c.amount + taken;
    if (left <= 0) throw new InputError('Nothing is left to reverse on this commission.');
    const r = { id: newId(), kind: 'reversal', of: c.id, partnerId: c.partnerId, customer: c.customer, invoice: c.invoice, base: 0, currency: c.currency, rate: c.rate, amount: -left, description: text(reason, 200) || 'Reversed by hand', at: new Date(this.now()).toISOString(), availableAt: new Date(this.now()).toISOString(), payoutId: null };
    this.d.commissions.push(r);
    this.save();
    return r;
  }

  status(c, now = this.now()) {
    if (c.payoutId) return this.d.payouts.find((p) => p.id === c.payoutId)?.sentAt ? 'paid' : 'in payout';
    return Date.parse(c.availableAt) <= now ? 'due' : 'on hold';
  }

  /** Totals for one partner, per currency: { usd: { onHold, due, inPayout, paid } }. */
  balances(partnerId, now = this.now()) {
    const out = {};
    for (const c of this.d.commissions) {
      if (c.partnerId !== partnerId) continue;
      const b = (out[c.currency] ??= { onHold: 0, due: 0, inPayout: 0, paid: 0 });
      const st = this.status(c, now);
      b[st === 'on hold' ? 'onHold' : st === 'due' ? 'due' : st === 'in payout' ? 'inPayout' : 'paid'] += c.amount;
    }
    return out;
  }

  // ---------- payouts ----------
  /**
   * Gathers every due commission into one payout per partner and currency, where the total
   * reaches the minimum. Tallyman doesn't send money: you pay, then mark the payout sent.
   */
  makePayouts(now = this.now()) {
    const groups = new Map();
    for (const c of this.d.commissions) {
      if (c.payoutId || Date.parse(c.availableAt) > now) continue;
      const k = `${c.partnerId}|${c.currency}`;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(c);
    }
    const made = [];
    for (const [k, list] of groups) {
      const [partnerId, currency] = k.split('|');
      const p = this.partner(partnerId);
      const total = list.reduce((a, c) => a + c.amount, 0);
      if (!p || p.status === 'pending' || total <= 0 || total < this.d.settings.minPayout) continue;
      const payout = { id: newId(), partnerId, currency, amount: total, entries: list.length, createdAt: new Date(now).toISOString(), sentAt: null, details: p.payoutDetails, note: '' };
      for (const c of list) c.payoutId = payout.id;
      this.d.payouts.push(payout);
      made.push(payout);
    }
    if (made.length) this.save();
    return made;
  }
  markSent(id, note) {
    const p = this.d.payouts.find((x) => x.id === id);
    if (!p) throw new InputError('No such payout.');
    p.sentAt = p.sentAt ?? new Date(this.now()).toISOString();
    if (note !== undefined) p.note = text(note, 300);
    this.save();
    return p;
  }
  cancelPayout(id) {
    const p = this.d.payouts.find((x) => x.id === id);
    if (!p) throw new InputError('No such payout.');
    if (p.sentAt) throw new InputError('This payout is marked as sent, so it can\'t be cancelled.');
    for (const c of this.d.commissions) if (c.payoutId === id) c.payoutId = null;
    this.d.payouts = this.d.payouts.filter((x) => x !== p);
    this.save();
  }
}

/** A payout file: one row per payout, for a bank, PayPal or Wise batch upload. */
export function payoutsCsv(ledger, payouts) {
  const esc = (v) => /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v);
  const rows = [['payout_id', 'partner', 'email', 'payout_details', 'amount', 'currency', 'commissions', 'created']];
  for (const p of payouts) {
    const partner = ledger.partner(p.partnerId);
    rows.push([p.id, partner?.name ?? '', partner?.email ?? '', p.details ?? '', (p.amount / 100).toFixed(2), p.currency.toUpperCase(), p.entries, p.createdAt.slice(0, 10)]);
  }
  // Stop a spreadsheet from treating a cell as a formula.
  return rows.map((r) => r.map((v) => esc(/^[=+\-@]/.test(String(v)) && isNaN(Number(v)) ? `'${v}` : v)).join(',')).join('\n') + '\n';
}
