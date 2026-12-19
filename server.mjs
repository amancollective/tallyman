// Runs Tallyman.
//   /app/              your dashboard, behind TALLYMAN_PASSWORD
//   /partner/#<link>   each partner's own page
//   /t.js              the tracking script for your website
//   /stripe/webhook    where Stripe sends payments and refunds
//   /api/...           the API for all of these
// Settings:
//   PORT, HOST              where to listen (default 127.0.0.1:8080; set HOST=0.0.0.0 on a server)
//   TALLYMAN_PASSWORD       your dashboard password (needed when not on your own computer)
//   STRIPE_WEBHOOK_SECRET   the signing secret of your Stripe webhook (starts whsec_)
//   TALLYMAN_API_KEY        optional: lets your app credit customers to partners from its own server
//   TALLYMAN_PUBLIC_URL     the address people reach Tallyman at, like https://partners.yoursaas.com
//   TALLYMAN_DATA_DIR       where everything is kept (default ./data)
//   TALLYMAN_TRUST_PROXY    set to 1 behind a proxy such as Render's
//   TALLYMAN_SECRET         signs sign-in cookies (made and kept in the data folder if not set)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Ledger, InputError, payoutsCsv } from './src/ledger.js';
import { verify, readInvoice, readRefund, SignatureError } from './src/stripe.js';
import { sameText, loadSecret, sessions, readCookie, sessionCookie, limiter, COOKIE } from './src/auth.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const SITE = path.join(here, 'site');
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8' };
const CSP = "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const MAX_BODY = 1024 * 1024;
const LOOPBACK = (ip) => ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';

export function staticFile(urlPath) {
  let rel;
  try { rel = decodeURIComponent(urlPath); } catch { return null; }
  if (rel.endsWith('/')) rel += 'index.html';
  const parts = rel.split('/').filter(Boolean);
  if (!parts.length || !['app', 'partner', 'shared', 'fonts', 't.js', 'logo.svg', 'favicon.svg'].includes(parts[0])) return null;
  if (parts.some((p) => p === '..' || p.startsWith('.'))) return null;
  const file = path.join(SITE, ...parts);
  return file.startsWith(SITE + path.sep) ? file : null;
}

export function createServer({ env = process.env, dataDir, log = console.log, now = () => Date.now() } = {}) {
  const dir = dataDir ?? env.TALLYMAN_DATA_DIR ?? path.join(here, 'data');
  const ledger = new Ledger(dir, { now });
  const password = env.TALLYMAN_PASSWORD || '';
  const webhookSecret = env.STRIPE_WEBHOOK_SECRET || '';
  const apiKey = env.TALLYMAN_API_KEY || '';
  const trustProxy = env.TALLYMAN_TRUST_PROXY === '1';
  const publicUrl = String(env.TALLYMAN_PUBLIC_URL || '').replace(/\/+$/, '');
  const secureCookies = publicUrl.startsWith('https://') || trustProxy;
  const auth = sessions(loadSecret(env, dir), { now });
  const version = crypto.createHash('sha256').update(password).digest('hex').slice(0, 12);
  const loginLimit = limiter({ max: 10, windowMs: 15 * 60e3, now });
  const clickLimit = limiter({ max: 30, windowMs: 60e3, now });
  const applyLimit = limiter({ max: 5, windowMs: 60 * 60e3, now });

  const send = (res, status, data, extra = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra });
    res.end(JSON.stringify(data));
  };
  const remoteOf = (req) => {
    const fwd = req.headers['x-forwarded-for'];
    return trustProxy ? String(fwd || '').split(',').pop().trim() || req.socket.remoteAddress : req.socket.remoteAddress;
  };
  const isAdmin = (req) => {
    const s = auth.read(readCookie(req.headers.cookie, COOKIE));
    if (s?.who === 'admin' && password && s.version === version) return true;
    return !password && LOOPBACK(remoteOf(req)) && !(req.headers['x-forwarded-for'] && !trustProxy);
  };
  async function readBody(req) {
    const chunks = [];
    let size = 0;
    for await (const c of req) { size += c.length; if (size > MAX_BODY) throw new InputError('That request is too big.'); chunks.push(c); }
    return Buffer.concat(chunks).toString('utf8');
  }
  async function readJson(req) {
    const raw = await readBody(req);
    try { return JSON.parse(raw || '{}'); } catch { throw new InputError("The request isn't valid JSON."); }
  }

  const linkFor = (p) => ledger.settings.siteUrl ? `${ledger.settings.siteUrl}/?${ledger.settings.param}=${encodeURIComponent(p.code)}` : `?${ledger.settings.param}=${encodeURIComponent(p.code)}`;
  const clicksFor = (id, days = 30) => {
    const since = new Date(now() - days * 86400e3).toISOString().slice(0, 10);
    return Object.entries(ledger.d.clicks[id] ?? {}).filter(([d]) => d >= since).reduce((a, [, n]) => a + n, 0);
  };
  const partnerSummary = (p) => ({
    ...p, link: linkFor(p), partnerPage: `/partner/#${p.token}`,
    clicks30: clicksFor(p.id), customers: ledger.d.referrals.filter((r) => r.partnerId === p.id).length,
    balances: ledger.balances(p.id),
  });
  const commissionOut = (c, { forPartner = false } = {}) => ({
    id: c.id, kind: c.kind, partnerId: c.partnerId,
    // Partners see their customers as short masked IDs, not who they are.
    customer: forPartner ? `${c.customer.slice(0, 7)}…${c.customer.slice(-4)}` : c.customer,
    invoice: forPartner ? undefined : c.invoice, base: c.base, currency: c.currency, rate: c.rate, amount: c.amount,
    description: c.description, at: c.at, availableAt: c.availableAt, status: ledger.status(c),
  });

  async function webhook(req, res) {
    const raw = await readBody(req);
    let event;
    try { event = verify(raw, req.headers['stripe-signature'], webhookSecret, { now: now() }); } catch (e) {
      if (e instanceof SignatureError) { log(`Tallyman: refused a webhook: ${e.message}`); return send(res, 400, { error: e.message }); }
      return send(res, 400, { error: 'That isn\'t a Stripe event.' });
    }
    if (!event?.id || !event.type) return send(res, 400, { error: 'That isn\'t a Stripe event.' });
    if (event.livemode === false && env.TALLYMAN_IGNORE_TEST_EVENTS === '1') return send(res, 200, { ignored: 'test mode' });
    if (!ledger.firstTime(event.id)) return send(res, 200, { duplicate: true });
    const obj = event.data?.object ?? {};
    let result = { handled: false };
    if (event.type === 'checkout.session.completed') {
      const code = obj.client_reference_id || obj.metadata?.tallyman_ref || obj.metadata?.ref;
      const customer = typeof obj.customer === 'string' ? obj.customer : obj.customer?.id;
      if (code && customer) result = { handled: true, ...ledger.refer(customer, code, 'link') };
    } else if (event.type === 'customer.created' || event.type === 'customer.updated') {
      const code = obj.metadata?.tallyman_ref;
      if (code) result = { handled: true, ...ledger.refer(obj.id, code, 'link') };
    } else if (event.type === 'invoice.paid' || event.type === 'invoice.payment_succeeded') {
      const c = ledger.invoicePaid(readInvoice(obj));
      result = { handled: true, commission: c?.id ?? null };
    } else if (event.type === 'charge.refunded') {
      const c = ledger.refunded(readRefund(obj));
      result = { handled: true, commission: c?.id ?? null };
    }
    ledger.save();
    return send(res, 200, { received: true, ...result, referral: undefined });
  }

  async function api(req, res, url) {
    const method = req.method;
    const route = url.pathname.replace(/\/+$/, '');
    let m;

    // ---------- open to everyone ----------
    if (route === '/api/click' && method === 'POST') {
      const cors = { 'Access-Control-Allow-Origin': '*' };
      const raw = await readBody(req);
      let code = '';
      try { code = JSON.parse(raw).ref; } catch { code = raw; }
      if (clickLimit.take(remoteOf(req))) ledger.click(String(code ?? '').slice(0, 40));
      res.writeHead(204, cors);
      return res.end();
    }
    if (route === '/api/click' && method === 'OPTIONS') { res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'Content-Type' }); return res.end(); }
    if (route === '/api/referrals' && method === 'POST') {
      const m2 = /^Bearer\s+(.+)$/i.exec(String(req.headers.authorization || ''));
      if (!apiKey || !m2 || !sameText(m2[1], apiKey)) return send(res, 401, { error: apiKey ? 'Wrong API key.' : 'Set TALLYMAN_API_KEY to use this.' });
      const b = await readJson(req);
      const out = ledger.refer(String(b.customer ?? ''), String(b.ref ?? ''), 'api');
      return send(res, out.ok ? (out.reason === 'already credited' ? 200 : 201) : out.reason === 'already credited to another partner' ? 409 : 400, { ok: out.ok, reason: out.reason });
    }
    if (route === '/api/program' && method === 'GET') {
      return send(res, 200, { program: ledger.settings.program, openSignup: ledger.settings.openSignup });
    }
    if (route === '/api/apply' && method === 'POST') {
      if (req.headers['x-tallyman'] !== '1') return send(res, 403, { error: 'Apply from the partner page.' });
      if (!ledger.settings.openSignup) return send(res, 403, { error: 'This program isn\'t taking applications right now.' });
      if (!applyLimit.take(remoteOf(req))) return send(res, 429, { error: 'Too many applications from here. Try again later.' });
      const b = await readJson(req);
      if (!String(b.email ?? '').trim()) throw new InputError('Add your email so the team can reach you.');
      const base = String(b.name ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'partner';
      let code = base.length >= 2 ? base : `partner-${base}`;
      for (let i = 2; ledger.byCode(code); i++) code = `${base}-${i}`;
      ledger.addPartner({ name: b.name, email: b.email, note: String(b.note ?? '').slice(0, 1000), code, status: 'pending' });
      return send(res, 201, { ok: true });
    }
    if ((m = /^\/api\/partner\/([A-Za-z0-9_-]{32})$/.exec(route))) {
      const p = ledger.byToken(m[1]);
      if (!p || p.status === 'pending') return send(res, 404, { error: 'This partner link isn\'t valid. Ask the program for a new one.' });
      if (method === 'GET') {
        const list = ledger.d.commissions.filter((c) => c.partnerId === p.id).sort((a, b) => b.at.localeCompare(a.at)).slice(0, 500);
        return send(res, 200, {
          program: ledger.settings.program, name: p.name, code: p.code, link: linkFor(p), rate: ledger.rateFor(p), months: ledger.settings.months,
          holdDays: ledger.settings.holdDays, minPayout: ledger.settings.minPayout, cookieDays: ledger.settings.cookieDays, status: p.status,
          coupons: p.coupons.length, clicks30: clicksFor(p.id), customers: ledger.d.referrals.filter((r) => r.partnerId === p.id).length,
          balances: ledger.balances(p.id), payoutDetails: p.payoutDetails,
          commissions: list.map((c) => commissionOut(c, { forPartner: true })),
          payouts: ledger.d.payouts.filter((x) => x.partnerId === p.id).map(({ id, amount, currency, createdAt, sentAt }) => ({ id, amount, currency, createdAt, sentAt })),
        });
      }
      if (method === 'PATCH') {
        if (req.headers['x-tallyman'] !== '1') return send(res, 403, { error: 'Changes must come from your partner page.' });
        const b = await readJson(req);
        ledger.updatePartner(p.id, { payoutDetails: b.payoutDetails });
        return send(res, 200, { ok: true });
      }
      return send(res, 405, { error: 'Not allowed.' });
    }

    // ---------- signing in ----------
    if (route === '/api/login' && method === 'POST') {
      if (req.headers['x-tallyman'] !== '1') return send(res, 403, { error: 'Sign in from the dashboard.' });
      if (!loginLimit.take(remoteOf(req))) return send(res, 429, { error: 'Too many tries. Wait 15 minutes and try again.' });
      const b = await readJson(req);
      if (!password || !sameText(String(b.password ?? ''), password)) return send(res, 401, { error: password ? 'That password isn\'t right.' : 'Set TALLYMAN_PASSWORD to sign in from another computer.' });
      return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(auth.make('admin', version), { secure: secureCookies }) });
    }
    if (route === '/api/logout' && method === 'POST') return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie('', { secure: secureCookies }) });

    // ---------- the dashboard ----------
    if (!isAdmin(req)) return send(res, 401, { error: 'Please sign in.', passwordSet: Boolean(password) });
    if (method !== 'GET' && req.headers['x-tallyman'] !== '1') return send(res, 403, { error: 'Changes must come from the dashboard.' });

    if (route === '/api/state' && method === 'GET') {
      return send(res, 200, {
        settings: ledger.settings,
        setup: { webhook: Boolean(webhookSecret), apiKey: Boolean(apiKey), passwordSet: Boolean(password), publicUrl },
        partners: ledger.d.partners.map(partnerSummary),
        commissions: ledger.d.commissions.slice().sort((a, b) => b.at.localeCompare(a.at)).slice(0, 1000).map((c) => commissionOut(c)),
        payouts: ledger.d.payouts.slice().reverse(),
        referrals: ledger.d.referrals.length,
      });
    }
    if (route === '/api/settings' && method === 'PUT') return send(res, 200, { settings: ledger.setSettings(await readJson(req)) });
    if (route === '/api/partners' && method === 'POST') return send(res, 201, { partner: partnerSummary(ledger.addPartner(await readJson(req))) });
    if ((m = /^\/api\/partners\/([a-f0-9]{12})(\/new-link)?$/.exec(route))) {
      if (!ledger.partner(m[1])) return send(res, 404, { error: 'No such partner.' });
      if (m[2] && method === 'POST') return send(res, 200, { partner: partnerSummary(ledger.newLink(m[1])) });
      if (!m[2] && method === 'PUT') return send(res, 200, { partner: partnerSummary(ledger.updatePartner(m[1], await readJson(req))) });
      if (!m[2] && method === 'DELETE') { ledger.removePartner(m[1]); return send(res, 200, { ok: true }); }
      return send(res, 405, { error: 'Not allowed.' });
    }
    if ((m = /^\/api\/commissions\/([a-f0-9]{12})\/reverse$/.exec(route)) && method === 'POST') {
      const b = await readJson(req);
      return send(res, 200, { commission: commissionOut(ledger.reverse(m[1], b.reason)) });
    }
    if (route === '/api/payouts' && method === 'POST') return send(res, 201, { payouts: ledger.makePayouts() });
    if (route === '/api/payouts.csv' && method === 'GET') {
      const which = url.searchParams.get('all') === '1' ? ledger.d.payouts : ledger.d.payouts.filter((p) => !p.sentAt);
      res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="tallyman-payouts-${new Date(now()).toISOString().slice(0, 10)}.csv"`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      return res.end(payoutsCsv(ledger, which));
    }
    if ((m = /^\/api\/payouts\/([a-f0-9]{12})$/.exec(route))) {
      if (method === 'PATCH') { const b = await readJson(req); return send(res, 200, { payout: ledger.markSent(m[1], b.note) }); }
      if (method === 'DELETE') { ledger.cancelPayout(m[1]); return send(res, 200, { ok: true }); }
      return send(res, 405, { error: 'Not allowed.' });
    }
    return send(res, 404, { error: 'Not found.' });
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    try {
      if (url.pathname === '/health') return send(res, 200, { ok: true });
      if (url.pathname === '/stripe/webhook' && req.method === 'POST') return await webhook(req, res);
      if (url.pathname.startsWith('/api/')) return await api(req, res, url);
      if (url.pathname === '/' || url.pathname === '/app') { res.writeHead(302, { Location: '/app/' }); return res.end(); }
      if (url.pathname === '/partner') { res.writeHead(302, { Location: '/partner/' }); return res.end(); }
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { Allow: 'GET, HEAD' }); return res.end(); }
      const file = staticFile(url.pathname);
      if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Not found.'); }
      const headers = { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
      if (file.endsWith('.html')) headers['Content-Security-Policy'] = CSP;
      if (url.pathname === '/t.js') {
        headers['Cache-Control'] = 'public, max-age=300';
        headers['Access-Control-Allow-Origin'] = '*';
        headers['Cross-Origin-Resource-Policy'] = 'cross-origin';
        // The script reads its settings from here, so a change in the dashboard reaches your site.
        res.writeHead(200, headers);
        const src = fs.readFileSync(file, 'utf8').replace('__SETTINGS__', JSON.stringify({ param: ledger.settings.param, days: ledger.settings.cookieDays }));
        return res.end(req.method === 'HEAD' ? undefined : src);
      }
      res.writeHead(200, headers);
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(file).pipe(res);
    } catch (e) {
      if (e instanceof InputError) return send(res, 400, { error: e.message });
      log(e);
      if (!res.headersSent) send(res, 500, { error: 'Something went wrong.' }); else res.end();
    }
  });
  Object.assign(server, { ledger, password, webhookSecret });
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 8080;
  let server;
  try { server = createServer(); } catch (e) { console.error(e.message); process.exit(1); }
  server.listen(port, process.env.HOST || '127.0.0.1', () => {
    console.log(`Tallyman is running at http://localhost:${port}/app/`);
    if (!server.webhookSecret) console.log('  No STRIPE_WEBHOOK_SECRET set, so Stripe payments can\'t be counted yet.');
    if (!server.password) console.log('  No TALLYMAN_PASSWORD set, so the dashboard only works from this computer.');
  });
}
