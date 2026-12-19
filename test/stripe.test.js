import test from 'node:test';
import assert from 'node:assert/strict';
import { verify, sign, readInvoice, readRefund, discountIds, SignatureError } from '../src/stripe.js';

test('accepts a correctly signed event and refuses anything else', () => {
  const raw = JSON.stringify({ id: 'evt_1', type: 'invoice.paid' });
  const now = Date.now();
  const header = sign(raw, 'whsec_x', Math.floor(now / 1000));
  assert.equal(verify(raw, header, 'whsec_x', { now }).id, 'evt_1');
  assert.throws(() => verify(raw, header, 'whsec_other', { now }), SignatureError);
  assert.throws(() => verify(raw.replace('paid', 'void'), header, 'whsec_x', { now }), SignatureError);
  assert.throws(() => verify(raw, header, 'whsec_x', { now: now + 10 * 60e3 }), /too old/);
  assert.throws(() => verify(raw, 'garbage', 'whsec_x', { now }), /malformed/);
  assert.throws(() => verify(raw, header, '', { now }), /STRIPE_WEBHOOK_SECRET/);
  // Stripe may send several v1 signatures while secrets roll over.
  assert.equal(verify(raw, `${header},v1=${'0'.repeat(64)}`, 'whsec_x', { now }).id, 'evt_1');
});

test('matches an HMAC-SHA256 worked out separately with openssl', () => {
  // printf '1700000000.{"a":1}' | openssl dgst -sha256 -hmac whsec_abc
  assert.equal(sign('{"a":1}', 'whsec_abc', 1700000000), 't=1700000000,v1=3b843bacfb18cc5554542fdcc84d815b399c52758e508a6fcecf0a2af4efea2b');
});

test('reads invoices from old and new Stripe API versions', () => {
  const old = readInvoice({ id: 'in_1', customer: 'cus_ABC123', amount_paid: 9900, tax: 900, currency: 'USD', created: 1700000000, charge: 'ch_1', payment_intent: 'pi_1', discount: { coupon: { id: 'LAUNCH' }, promotion_code: 'promo_1' } });
  assert.deepEqual([old.amount, old.currency, old.created], [9000, 'usd', 1700000000000]);
  assert.deepEqual(old.discounts.sort(), ['LAUNCH', 'promo_1']);
  assert.deepEqual(old.payments.sort(), ['ch_1', 'pi_1']);
  const neu = readInvoice({ id: 'in_2', customer: { id: 'cus_X' }, amount_paid: 4900, total_taxes: [{ amount: 100 }], currency: 'eur', status_transitions: { paid_at: 1700000100 }, discounts: ['di_1', { promotion_code: 'promo_2', coupon: { id: 'SAVE' } }], payments: { data: [{ payment: { payment_intent: 'pi_9' } }] } });
  assert.deepEqual([neu.customer, neu.amount, neu.created], ['cus_X', 4800, 1700000100000]);
  assert.ok(neu.discounts.includes('promo_2') && neu.discounts.includes('SAVE') && neu.discounts.includes('di_1'));
  assert.deepEqual(neu.payments, ['pi_9']);
  assert.deepEqual(discountIds({}), []);
  assert.deepEqual(readRefund({ id: 'ch_1', payment_intent: { id: 'pi_1' }, amount: 9900, amount_refunded: 4950 }), { charge: 'ch_1', paymentIntent: 'pi_1', invoice: null, customer: null, amount: 9900, refunded: 4950 });
});
