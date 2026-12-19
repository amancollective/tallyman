// A partner's own page: their link, their numbers and what they're owed.
(() => {
  const $ = (id) => document.getElementById(id);
  const token = location.hash.slice(1);
  const demo = token === 'demo';
  let currency = 'usd';

  function el(tag, attrs = {}, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'text') e.textContent = v; else e.setAttribute(k, v);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) e.append(kid);
    return e;
  }
  let toastTimer;
  function toast(msg) { const t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 3000); }
  const money = (cents, cur = currency) => new Intl.NumberFormat(undefined, { style: 'currency', currency: cur.toUpperCase() }).format(cents / 100);
  const day = (iso) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  const STATUS = { due: ['due', 'Ready'], 'on hold': ['hold', 'On hold'], 'in payout': ['inpayout', 'Being paid'], paid: ['paid', 'Paid'] };
  function message(text) { $('message').textContent = text; $('message').hidden = false; }

  function render(d) {
    document.title = `${d.program} · Partner page`;
    $('program').textContent = d.program;
    $('hello').textContent = `Hi ${d.name.split(' ')[0]}`;
    currency = Object.keys(d.balances)[0] ?? 'usd';
    const b = d.balances[currency] ?? { onHold: 0, due: 0, inPayout: 0, paid: 0 };
    $('link').value = d.link;
    const how = d.months ? `for their first ${d.months} month${d.months === 1 ? '' : 's'}` : 'for as long as they pay';
    $('terms').textContent = `You earn ${d.rate}% of what each customer you send pays, ${how}. Your link is remembered for ${d.cookieDays} days. Commissions are held ${d.holdDays} days in case of refunds, then paid once you're owed ${money(d.minPayout)} or more.`;
    $('coupon-note').hidden = !d.coupons;
    $('clicks').textContent = d.clicks30.toLocaleString();
    $('customers').textContent = d.customers.toLocaleString();
    $('hold').textContent = money(b.onHold);
    $('due').textContent = money(b.due + b.inPayout);
    $('paid').textContent = money(b.paid);
    $('details').value = d.payoutDetails ?? '';
    $('commissions').replaceChildren(...d.commissions.map((c) => {
      const [cls, label] = STATUS[c.status] ?? ['', c.status];
      return el('tr', {}, el('td', { text: day(c.at) }), el('td', { class: 'mono', text: c.customer }), el('td', { text: c.kind === 'payment' ? `${c.description || 'Payment'} · ${c.rate}%` : c.description }),
        el('td', { class: `num ${c.amount < 0 ? 'neg' : 'pos'}`, text: money(c.amount, c.currency) }),
        el('td', {}, el('span', { class: `pill ${cls}`, text: c.status === 'on hold' ? `Until ${day(c.availableAt)}` : label })));
    }));
    if (!d.commissions.length) $('commissions').append(el('tr', {}, el('td', { colspan: '5', class: 'mute', text: 'Nothing yet. Commissions show here when someone you sent pays.' })));
    $('page').hidden = false;
  }

  $('copy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText($('link').value); toast('Link copied.'); } catch { $('link').select(); }
  });
  $('details-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (demo) { $('details-saved').textContent = 'Saved (demo only).'; return; }
    try {
      const res = await fetch(`/api/partner/${token}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', 'X-Tallyman': '1' }, body: JSON.stringify({ payoutDetails: $('details').value }) });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Couldn\'t save.');
      $('details-saved').textContent = 'Saved.';
    } catch (err) { toast(err.message); }
  });
  $('apply-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    $('apply-error').hidden = true;
    try {
      const res = await fetch('/api/apply', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Tallyman': '1' }, body: JSON.stringify({ name: f.elements.namedItem('name').value, email: f.elements.namedItem('email').value, note: f.elements.namedItem('note').value }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Couldn\'t send your application.');
      $('apply').hidden = true;
      message('Thanks! The team will look at your application and get back to you by email.');
    } catch (err) { $('apply-error').textContent = err.message; $('apply-error').hidden = false; }
  });

  async function start() {
    if (demo) {
      $('demo-note').hidden = false;
      const now = Date.now();
      const iso = (d) => new Date(now - d * 86400e3).toISOString();
      const c = (d, desc, amount, status, kind = 'payment') => ({ at: iso(d), availableAt: new Date(now + (30 - d) * 86400e3).toISOString(), customer: 'cus_Nor…h123', description: desc, kind, rate: 20, amount, currency: 'usd', status });
      return render({
        program: 'Example SaaS partners', name: 'Maya Example', link: 'https://yoursaas.example/?ref=maya', rate: 20, months: 12, holdDays: 30, minPayout: 5000, cookieDays: 60, coupons: 1,
        clicks30: 412, customers: 9, balances: { usd: { onHold: 5940, due: 2960, inPayout: 0, paid: 31680 } }, payoutDetails: 'PayPal: maya@example.com',
        commissions: [c(3, 'Pro plan', 1980, 'on hold'), c(12, 'Pro plan', 1980, 'on hold'), c(20, 'Refund', -1980, 'on hold', 'refund'), c(25, 'Pro plan', 1980, 'on hold'), c(40, 'Pro plan', 1980, 'due'), c(45, 'Starter plan', 980, 'due'), c(70, 'Pro plan', 1980, 'paid')],
      });
    }
    if (/^[A-Za-z0-9_-]{32}$/.test(token)) {
      const res = await fetch(`/api/partner/${token}`);
      const data = await res.json().catch(() => ({}));
      if (res.ok) return render(data);
      return message(data.error || 'This partner link isn\'t valid.');
    }
    const p = await fetch('/api/program').then((r) => r.json()).catch(() => null);
    if (p) { $('program').textContent = p.program; document.title = `${p.program} · Partners`; }
    if (p?.openSignup) { $('hello').textContent = `Become a ${p.program} partner`; $('apply').hidden = false; }
    else message('Open the link the program sent you to see your partner page.');
  }
  start().catch((e) => message(e.message));
})();
