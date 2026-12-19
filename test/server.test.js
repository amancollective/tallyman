import test from 'node:test';
import assert from 'node:assert/strict';
import { start, invoice, SECRET } from './helpers.js';
import { staticFile } from '../server.mjs';

const addPartner = async (call, body = { name: 'Maya Example', code: 'maya', email: 'maya@example.com' }) => {
  const r = await call('/api/partners', { method: 'POST', body });
  assert.equal(r.status, 201);
  return (await r.json()).partner;
};

test('the dashboard only opens on this computer until a password is set', async () => {
  const s = await start();
  try {
    assert.equal((await s.call('/api/state')).status, 200);
    assert.equal((await s.call('/api/state', { headers: { 'X-Forwarded-For': '203.0.113.9' } })).status, 401);
  } finally { await s.close(); }
  const t = await start({ TALLYMAN_PASSWORD: 'pw' });
  try {
    assert.equal((await t.call('/api/state')).status, 401);
    assert.equal((await t.call('/api/login', { method: 'POST', body: { password: 'nope' } })).status, 401);
    assert.equal((await t.call('/api/login', { method: 'POST', body: { password: 'pw' } })).status, 200);
    assert.equal((await t.call('/api/state')).status, 200);
    assert.equal((await t.call('/api/partners', { method: 'POST', body: { name: 'x' }, headers: { 'X-Tallyman': '' } })).status, 403);
  } finally { await t.close(); }
});

test('a Checkout sign-up through a partner link, then payments, refunds and a payout', async () => {
  const s = await start();
  try {
    await s.call('/api/settings', { method: 'PUT', body: { siteUrl: 'https://yoursaas.example', holdDays: 0, minPayout: 1000 } });
    const maya = await addPartner(s.call);
    assert.equal(maya.link, 'https://yoursaas.example/?ref=maya');

    let r = await s.event('checkout.session.completed', { id: 'cs_1', client_reference_id: 'maya', customer: 'cus_North123' });
    assert.equal(r.status, 200);
    const inv1 = invoice('cus_North123', 4900);
    const inv2 = invoice('cus_North123', 9900);
    await s.event('invoice.paid', inv1);
    r = await s.event('invoice.paid', inv2, { id: 'evt_dup' });
    assert.equal((await r.json()).handled, true);
    r = await s.event('invoice.paid', inv2, { id: 'evt_dup' });
    assert.equal((await r.json()).duplicate, true, 'Stripe resending an event counts once');
    await s.event('invoice.paid', invoice('cus_Stranger1', 9900));
    await s.event('charge.refunded', { id: inv2.charge, object: 'charge', amount: 9900, amount_refunded: 9900, payment_intent: inv2.payment_intent });

    let st = await (await s.call('/api/state')).json();
    assert.deepEqual(st.commissions.map((c) => c.amount).sort((a, b) => a - b), [-1980, 980, 1980]);
    assert.equal(st.partners[0].customers, 1);
    assert.equal(st.partners[0].balances.usd.due, 980);

    r = await s.call('/api/payouts', { method: 'POST' });
    assert.equal(r.status, 201);
    assert.deepEqual((await r.json()).payouts, [], '$9.80 is under the $10 minimum');
    await s.event('invoice.paid', invoice('cus_North123', 9900));
    const { payouts } = await (await s.call('/api/payouts', { method: 'POST' })).json();
    assert.equal(payouts[0].amount, 2960);
    const csv = await (await s.call('/api/payouts.csv')).text();
    assert.match(csv, /Maya Example,maya@example.com,,29.60,USD,4,/);
    r = await s.call(`/api/payouts/${payouts[0].id}`, { method: 'PATCH', body: { note: 'PayPal batch 7' } });
    assert.ok((await r.json()).payout.sentAt);
    st = await (await s.call('/api/state')).json();
    assert.equal(st.partners[0].balances.usd.paid, 2960);
  } finally { await s.close(); }
});

test('refuses webhooks that Stripe didn\'t sign', async () => {
  const s = await start();
  try {
    const raw = JSON.stringify({ id: 'evt_x', type: 'invoice.paid', data: { object: invoice('cus_X123456', 100000) } });
    let r = await fetch(`${s.base}/stripe/webhook`, { method: 'POST', body: raw, headers: { 'Stripe-Signature': 't=1,v1=abc' } });
    assert.equal(r.status, 400);
    r = await s.event('invoice.paid', invoice('cus_X123456', 100), { t: Math.floor(Date.now() / 1000) - 3600 });
    assert.equal(r.status, 400);
    assert.match((await r.json()).error, /too old/);
  } finally { await s.close(); }
  const t = await start({ STRIPE_WEBHOOK_SECRET: '' });
  try {
    const r = await t.event('invoice.paid', invoice('cus_X123456', 100));
    assert.equal(r.status, 400);
  } finally { await t.close(); }
  void SECRET;
});

test('your app can credit customers from its own server with the API key', async () => {
  const s = await start({ TALLYMAN_API_KEY: 'tk_live_secret' });
  try {
    await addPartner(s.call);
    const post = (body, key = 'tk_live_secret') => fetch(`${s.base}/api/referrals`, { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal((await post({ customer: 'cus_Api12345', ref: 'maya' }, 'wrong')).status, 401);
    assert.equal((await post({ customer: 'cus_Api12345', ref: 'maya' })).status, 201);
    assert.equal((await post({ customer: 'cus_Api12345', ref: 'maya' })).status, 200, 'asking twice is fine');
    await s.call('/api/partners', { method: 'POST', body: { name: 'Sam', code: 'sam' } });
    assert.equal((await post({ customer: 'cus_Api12345', ref: 'sam' })).status, 409, 'the first partner keeps the customer');
    assert.equal((await post({ customer: 'cus_Api12345', ref: 'nobody' })).status, 400);
  } finally { await s.close(); }
});

test('counts clicks from the tracking script', async () => {
  const s = await start();
  try {
    await addPartner(s.call);
    const r = await fetch(`${s.base}/api/click`, { method: 'POST', body: 'maya', headers: { 'Content-Type': 'text/plain' } });
    assert.equal(r.status, 204);
    assert.equal(r.headers.get('access-control-allow-origin'), '*');
    await fetch(`${s.base}/api/click`, { method: 'POST', body: JSON.stringify({ ref: 'maya' }) });
    await fetch(`${s.base}/api/click`, { method: 'POST', body: 'nobody' });
    const st = await (await s.call('/api/state')).json();
    assert.equal(st.partners[0].clicks30, 2);
    const js = await (await fetch(`${s.base}/t.js`)).text();
    assert.match(js, /const S = \{"param":"ref","days":60\}/);
  } finally { await s.close(); }
});

test('partners see their own page, and only their own', async () => {
  const s = await start();
  try {
    await s.call('/api/settings', { method: 'PUT', body: { holdDays: 30 } });
    const maya = await addPartner(s.call);
    const sam = await addPartner(s.call, { name: 'Sam', code: 'sam' });
    await s.event('checkout.session.completed', { client_reference_id: 'maya', customer: 'cus_North123' });
    await s.event('invoice.paid', invoice('cus_North123', 9900));
    const token = maya.partnerPage.split('#')[1];
    const page = await (await fetch(`${s.base}/api/partner/${token}`)).json();
    assert.equal(page.name, 'Maya Example');
    assert.equal(page.balances.usd.onHold, 1980);
    assert.equal(page.commissions.length, 1);
    assert.equal(page.commissions[0].customer, 'cus_Nor…h123', 'customer IDs are masked');
    assert.equal(page.commissions[0].invoice, undefined);
    assert.equal(page.email, undefined);
    const samPage = await (await fetch(`${s.base}/api/partner/${sam.partnerPage.split('#')[1]}`)).json();
    assert.equal(samPage.commissions.length, 0);
    assert.equal((await fetch(`${s.base}/api/partner/${'x'.repeat(32)}`)).status, 404);
    let r = await fetch(`${s.base}/api/partner/${token}`, { method: 'PATCH', headers: { 'X-Tallyman': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ payoutDetails: 'Wise: maya@example.com', name: 'Hacked' }) });
    assert.equal(r.status, 200);
    const st = await (await s.call('/api/state')).json();
    const m = st.partners.find((p) => p.id === maya.id);
    assert.equal(m.payoutDetails, 'Wise: maya@example.com');
    assert.equal(m.name, 'Maya Example', 'partners can only change their payout details');
    // A new link stops the old one working.
    await s.call(`/api/partners/${maya.id}/new-link`, { method: 'POST' });
    r = await fetch(`${s.base}/api/partner/${token}`);
    assert.equal(r.status, 404);
  } finally { await s.close(); }
});

test('people can apply only when sign-up is open, and wait for approval', async () => {
  const s = await start();
  try {
    const apply = (body) => fetch(`${s.base}/api/apply`, { method: 'POST', headers: { 'X-Tallyman': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal((await apply({ name: 'Jo', email: 'jo@example.com' })).status, 403);
    await s.call('/api/settings', { method: 'PUT', body: { openSignup: true } });
    assert.equal((await apply({ name: 'Jo Blog', email: 'jo@example.com', note: 'I write a newsletter' })).status, 201);
    let st = await (await s.call('/api/state')).json();
    assert.equal(st.partners[0].status, 'pending');
    assert.equal(st.partners[0].code, 'jo-blog');
    // A pending partner's link and page don't work yet.
    assert.equal((await fetch(`${s.base}/api/partner/${st.partners[0].token}`)).status, 404);
    await s.event('checkout.session.completed', { client_reference_id: 'jo-blog', customer: 'cus_Pending1' });
    await s.event('invoice.paid', invoice('cus_Pending1', 9900));
    st = await (await s.call('/api/state')).json();
    assert.equal(st.commissions.length, 0);
  } finally { await s.close(); }
});

test('a partner with commissions can be paused but not deleted', async () => {
  const s = await start();
  try {
    const maya = await addPartner(s.call);
    await s.event('checkout.session.completed', { client_reference_id: 'maya', customer: 'cus_North123' });
    await s.event('invoice.paid', invoice('cus_North123', 9900));
    assert.equal((await s.call(`/api/partners/${maya.id}`, { method: 'DELETE' })).status, 400);
    assert.equal((await s.call(`/api/partners/${maya.id}`, { method: 'PUT', body: { status: 'paused' } })).status, 200);
    const other = await addPartner(s.call, { name: 'Unused' });
    assert.equal((await s.call(`/api/partners/${other.id}`, { method: 'DELETE' })).status, 200);
  } finally { await s.close(); }
});

test('serves only the site\'s own files, with a strict content policy', async () => {
  assert.equal(staticFile('/../server.mjs'), null);
  assert.equal(staticFile('/data/tallyman.json'), null);
  assert.ok(staticFile('/app/').endsWith('site/app/index.html'));
  const s = await start();
  try {
    assert.match((await fetch(`${s.base}/app/`)).headers.get('content-security-policy'), /frame-ancestors 'none'/);
  } finally { await s.close(); }
});
