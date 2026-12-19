import test from 'node:test';
import assert from 'node:assert/strict';
import { Ledger, checkSettings, payoutsCsv, InputError } from '../src/ledger.js';
import { tmpDir } from './helpers.js';

const DAY = 86400e3;
const T0 = Date.parse('2026-01-10T12:00:00Z');

function setup(settings = {}) {
  let t = T0;
  const l = new Ledger(tmpDir(), { now: () => t });
  l.setSettings(settings);
  const maya = l.addPartner({ name: 'Maya Example', code: 'maya' });
  return { l, maya, at: (ms) => { t = ms; }, now: () => t };
}
const inv = (customer, amount, at, id, extra = {}) => ({ invoice: id, customer, amount, currency: 'usd', created: at, description: 'Pro', discounts: [], payments: [`ch_${id}`], ...extra });

test('a referred customer\'s payments earn commission, upgrades included', () => {
  const { l, maya } = setup();
  assert.ok(l.refer('cus_north1', 'maya', 'link').ok);
  const a = l.invoicePaid(inv('cus_north1', 4900, T0, 'in_1'));
  const b = l.invoicePaid(inv('cus_north1', 9900, T0 + 30 * DAY, 'in_2'));
  assert.deepEqual([a.amount, b.amount], [980, 1980]);
  assert.equal(l.invoicePaid(inv('cus_north1', 9900, T0 + 30 * DAY, 'in_2')), null, 'the same invoice twice counts once');
  assert.equal(l.invoicePaid(inv('cus_other1', 9900, T0, 'in_3')), null, 'customers nobody referred earn nothing');
  assert.equal(maya.code, 'maya');
});

test('the first partner keeps a customer', () => {
  const { l } = setup();
  l.addPartner({ name: 'Sam', code: 'sam' });
  assert.ok(l.refer('cus_north1', 'maya', 'link').ok);
  const second = l.refer('cus_north1', 'sam', 'link');
  assert.equal(second.ok, false);
  assert.match(second.reason, /another partner/);
  assert.equal(l.refer('not-a-customer', 'maya').ok, false);
  assert.equal(l.refer('cus_x123456', 'nobody').ok, false);
});

test('commission stops after the set number of months', () => {
  const { l } = setup({ months: 3 });
  l.refer('cus_north1', 'maya', 'link');
  assert.ok(l.invoicePaid(inv('cus_north1', 9900, T0 + 80 * DAY, 'in_1')));
  assert.equal(l.invoicePaid(inv('cus_north1', 9900, T0 + 100 * DAY, 'in_2')), null);
  l.setSettings({ months: 0 });
  assert.ok(l.invoicePaid(inv('cus_north1', 9900, T0 + 1000 * DAY, 'in_3')), '0 months means for as long as they pay');
});

test('a partner\'s own rate wins over the program rate', () => {
  const { l, maya } = setup({ rate: 20 });
  l.updatePartner(maya.id, { rate: 30 });
  l.refer('cus_north1', 'maya', 'link');
  assert.equal(l.invoicePaid(inv('cus_north1', 9900, T0, 'in_1')).amount, 2970);
});

test('a partner\'s coupon credits the customer to them', () => {
  const { l } = setup();
  l.addPartner({ name: 'Sam', code: 'sam', coupons: ['promo_SAM'] });
  const c = l.invoicePaid(inv('cus_coupon1', 9900, T0, 'in_1', { discounts: ['promo_SAM'] }));
  assert.equal(c.amount, 1980);
  assert.equal(l.referral('cus_coupon1').source, 'coupon');
});

test('refunds take back commission in proportion, once', () => {
  const { l } = setup();
  l.refer('cus_north1', 'maya', 'link');
  const pay = l.invoicePaid(inv('cus_north1', 9900, T0, 'in_1'));
  const half = l.refunded({ charge: 'ch_in_1', amount: 9900, refunded: 4950 });
  assert.equal(half.amount, -990);
  assert.equal(l.refunded({ charge: 'ch_in_1', amount: 9900, refunded: 4950 }), null, 'the same refund again takes nothing more');
  const rest = l.refunded({ charge: 'ch_in_1', amount: 9900, refunded: 9900 });
  assert.equal(rest.amount, -990);
  assert.equal(pay.amount + half.amount + rest.amount, 0);
  assert.equal(l.refunded({ charge: 'ch_unknown', amount: 100, refunded: 100 }), null);
});

test('commissions are held, then gathered into payouts you mark as sent', () => {
  const { l, maya, at } = setup({ holdDays: 30, minPayout: 2000 });
  l.updatePartner(maya.id, { payoutDetails: 'PayPal: maya@example.com' });
  l.refer('cus_north1', 'maya', 'link');
  l.invoicePaid(inv('cus_north1', 9900, T0, 'in_1'));
  assert.deepEqual(l.balances(maya.id).usd, { onHold: 1980, due: 0, inPayout: 0, paid: 0 });
  assert.deepEqual(l.makePayouts(), [], 'nothing is due during the hold');
  at(T0 + 31 * DAY);
  assert.equal(l.balances(maya.id).usd.due, 1980);
  assert.deepEqual(l.makePayouts(), [], 'under the minimum');
  l.invoicePaid(inv('cus_north1', 9900, T0 + 1 * DAY, 'in_2'));
  const [p] = l.makePayouts();
  assert.equal(p.amount, 3960);
  assert.equal(p.details, 'PayPal: maya@example.com');
  assert.equal(l.balances(maya.id).usd.inPayout, 3960);
  const csv = payoutsCsv(l, [p]);
  assert.match(csv, /payout_id,partner,email,payout_details,amount,currency/);
  assert.match(csv, /Maya Example,,PayPal: maya@example.com,39.60,USD,2,/);
  l.markSent(p.id, 'PayPal batch 12');
  assert.equal(l.balances(maya.id).usd.paid, 3960);
  assert.throws(() => l.cancelPayout(p.id), InputError);
});

test('a cancelled payout puts its commissions back', () => {
  const { l, maya, at } = setup({ holdDays: 0, minPayout: 0 });
  l.refer('cus_north1', 'maya', 'link');
  l.invoicePaid(inv('cus_north1', 9900, T0, 'in_1'));
  at(T0 + 1000);
  const [p] = l.makePayouts();
  l.cancelPayout(p.id);
  assert.equal(l.balances(maya.id).usd.due, 1980);
});

test('reversing by hand adds an opposite entry', () => {
  const { l, maya } = setup();
  l.refer('cus_north1', 'maya', 'link');
  const c = l.invoicePaid(inv('cus_north1', 9900, T0, 'in_1'));
  const r = l.reverse(c.id, 'Fraudulent sign-up');
  assert.equal(r.amount, -1980);
  assert.throws(() => l.reverse(c.id), /Nothing is left/);
  assert.equal(Object.values(l.balances(maya.id).usd).reduce((a, b) => a + b, 0), 0);
});

test('payout files can\'t smuggle in spreadsheet formulas', () => {
  const { l, maya } = setup();
  l.updatePartner(maya.id, { name: '=HYPERLINK("x")', payoutDetails: '+cmd' });
  const csv = payoutsCsv(l, [{ id: 'p1', partnerId: maya.id, details: '+cmd', amount: 100, currency: 'usd', entries: 1, createdAt: '2026-01-01T00:00:00Z' }]);
  assert.match(csv, /"'=HYPERLINK\(""x""\)"/);
  assert.match(csv, /,'\+cmd,/);
});

test('checks settings and partners', () => {
  assert.throws(() => checkSettings({ rate: 150 }), /rate/);
  assert.throws(() => checkSettings({ siteUrl: 'javascript:alert(1)' }), /https/);
  assert.equal(checkSettings({ siteUrl: 'https://yoursaas.com/' }).siteUrl, 'https://yoursaas.com');
  const { l } = setup();
  assert.throws(() => l.addPartner({ name: 'Other Maya', code: 'maya' }), /already used/);
  assert.throws(() => l.addPartner({ name: 'Bad', code: 'Has Spaces' }), /link code/);
  assert.equal(l.addPartner({ name: 'Devtools Weekly' }).code, 'devtools-weekly');
});
