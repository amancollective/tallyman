import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../server.mjs';
import { sign } from '../src/stripe.js';

export const SECRET = 'whsec_test_secret';
export const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tallyman-'));

export async function start(env = {}, opts = {}) {
  const dataDir = tmpDir();
  const server = createServer({ env: { STRIPE_WEBHOOK_SECRET: SECRET, ...env }, dataDir, log: () => {}, ...opts });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (p, { method = 'GET', body, headers = {}, raw } = {}) => {
    const res = await fetch(base + p, {
      method,
      headers: { ...(method !== 'GET' ? { 'X-Tallyman': '1' } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers },
      body: raw ?? (body ? JSON.stringify(body) : undefined),
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0].endsWith('=') ? '' : set.split(';')[0];
    return res;
  };
  let n = 0;
  const event = (type, object, { id = `evt_${++n}`, t } = {}) => {
    const raw = JSON.stringify({ id, type, livemode: false, data: { object } });
    return fetch(`${base}/stripe/webhook`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Stripe-Signature': sign(raw, SECRET, t) }, body: raw });
  };
  return { server, base, call, event, dataDir, close: () => new Promise((r) => server.close(r)) };
}

let inv = 0;
export const invoice = (customer, amount, extra = {}) => ({ id: `in_${++inv}`, object: 'invoice', customer, amount_paid: amount, currency: 'usd', created: Math.floor(Date.now() / 1000), charge: `ch_${inv}`, payment_intent: `pi_${inv}`, lines: { data: [{ description: '1 × Pro (at $99.00 / month)' }] }, ...extra });
