// Your Tallyman dashboard: partners, commissions, payouts and settings.
(() => {
  const $ = (id) => document.getElementById(id);
  let state = null;
  let editing = null;

  function el(tag, attrs = {}, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else if (k === 'text') e.textContent = v;
      else e.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) e.append(kid);
    return e;
  }
  let toastTimer;
  function toast(msg) { const t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 3500); }
  async function api(path, { method = 'GET', body } = {}) {
    const res = await fetch(`/api${path}`, { method, headers: { Accept: 'application/json', ...(method !== 'GET' ? { 'Content-Type': 'application/json', 'X-Tallyman': '1' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { const e = new Error(data.error || `Something went wrong (${res.status}).`); e.status = res.status; e.data = data; throw e; }
    return data;
  }
  const field = (form, name) => form.elements.namedItem(name);
  const money = (cents, currency = 'usd') => new Intl.NumberFormat(undefined, { style: 'currency', currency: currency.toUpperCase() }).format(cents / 100);
  const sumBy = (key) => {
    const t = {};
    for (const p of state.partners) for (const [cur, b] of Object.entries(p.balances)) t[cur] = (t[cur] ?? 0) + b[key];
    const parts = Object.entries(t).filter(([, v]) => v);
    return parts.length ? parts.map(([c, v]) => money(v, c)).join(' + ') : money(0);
  };
  const day = (iso) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  const partnerName = (id) => state.partners.find((p) => p.id === id)?.name ?? 'Deleted partner';
  const pill = (cls, text) => el('span', { class: `pill ${cls}`, text });
  const STATUS = { due: ['due', 'Due'], 'on hold': ['hold', 'On hold'], 'in payout': ['inpayout', 'In a payout'], paid: ['paid', 'Paid'] };
  const base = () => state.setup.publicUrl || location.origin;

  // ---------- sign in ----------
  $('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('login-error').hidden = true;
    try { await api('/login', { method: 'POST', body: { password: $('login-password').value } }); $('login-password').value = ''; await load(); } catch (err) { $('login-error').textContent = err.message; $('login-error').hidden = false; }
  });
  $('logout').addEventListener('click', async () => { await api('/logout', { method: 'POST' }).catch(() => {}); location.reload(); });

  async function load(tab) {
    try { state = await api('/state'); } catch (e) {
      if (e.status === 401) {
        $('dash').hidden = true; $('login').hidden = false;
        if (e.data?.passwordSet === false) $('login-lead').textContent = 'This dashboard only opens on the computer running Tallyman until TALLYMAN_PASSWORD is set.';
        return;
      }
      return toast(e.message);
    }
    $('login').hidden = true; $('dash').hidden = false;
    $('logout').hidden = !state.setup.passwordSet;
    render();
    show(tab ?? current);
  }

  // ---------- tabs ----------
  let current = 'overview';
  function show(tab) {
    current = tab;
    for (const b of document.querySelectorAll('#tabs button')) b.setAttribute('aria-current', b.dataset.tab === tab ? 'page' : 'false');
    for (const t of ['overview', 'partners', 'commissions', 'payouts', 'settings']) $(`t-${t}`).hidden = t !== tab;
  }
  for (const b of document.querySelectorAll('#tabs button')) b.addEventListener('click', () => show(b.dataset.tab));

  function render() {
    const s = state.settings;
    $('program-name').textContent = s.program;
    document.title = `${s.program} · Tallyman`;
    $('o-due').textContent = sumBy('due');
    $('o-hold').textContent = sumBy('onHold');
    $('o-paid').textContent = sumBy('paid');
    $('o-customers').textContent = state.referrals.toLocaleString();
    const item = (ok, title, help) => el('li', {}, el('span', { class: `mark ${ok ? 'ok' : 'todo'}`, 'aria-hidden': 'true', text: ok ? '✓' : '!' }), el('div', {}, el('strong', { text: `${ok ? '' : 'To do: '}${title}` }), el('p', { class: 'mute', text: help })));
    $('setup').replaceChildren(
      item(Boolean(s.siteUrl), 'Your website', s.siteUrl ? `Partner links point to ${s.siteUrl}.` : 'Add your website in Settings, so partner links point to it.'),
      item(state.setup.webhook, 'Stripe webhook', state.setup.webhook ? 'Tallyman can check that payments really come from Stripe.' : 'Add a webhook in Stripe and put its signing secret in STRIPE_WEBHOOK_SECRET. Settings shows how.'),
      item(state.setup.passwordSet, 'Dashboard password', state.setup.passwordSet ? 'Set with TALLYMAN_PASSWORD.' : 'Set TALLYMAN_PASSWORD before putting this on a server.'),
      item(state.partners.length > 0, 'Your first partner', state.partners.length ? `${state.partners.length} partner${state.partners.length === 1 ? '' : 's'}.` : 'Add a partner, then send them their partner page.'),
    );
    renderPartners(); renderCommissions(); renderPayouts(); renderSettings();
  }

  // ---------- partners ----------
  function renderPartners() {
    $('partners').replaceChildren(...state.partners.map((p) => {
      const cur = Object.keys(p.balances)[0] ?? 'usd';
      const b = p.balances[cur] ?? { due: 0, onHold: 0 };
      return el('tr', {},
        el('td', {}, el('strong', { text: p.name }), ' ', p.status !== 'active' ? pill(p.status, p.status === 'pending' ? 'Waiting' : 'Paused') : null, el('span', { class: 'sub', text: [p.email, p.rate != null ? `${p.rate}%` : null].filter(Boolean).join(' · ') })),
        el('td', { class: 'link', title: p.link, text: p.link }),
        el('td', { class: 'num', text: p.clicks30 }),
        el('td', { class: 'num', text: p.customers }),
        el('td', { class: 'num', text: money(b.due, cur) }),
        el('td', { class: 'num', text: money(b.onHold, cur) }),
        el('td', { class: 'acts' },
          el('button', { class: 'btn small', type: 'button', onclick: () => copy(`${base()}${p.partnerPage}`, 'Partner page link copied. Send it to them.') , text: 'Copy their page link' }), ' ',
          el('button', { class: 'btn small', type: 'button', onclick: () => partnerForm(p), text: 'Edit' })));
    }));
    if (!state.partners.length) $('partners').append(el('tr', {}, el('td', { colspan: '7', class: 'mute', text: 'No partners yet. Add one, then send them their page link.' })));
  }
  async function copy(text, msg) {
    try { await navigator.clipboard.writeText(text); toast(msg); } catch { prompt('Copy this:', text); }
  }
  function partnerForm(p) {
    editing = p ?? null;
    const f = $('partner-form');
    f.reset();
    $('pf-title').textContent = p ? `Edit ${p.name}` : 'Add a partner';
    $('pf-delete').hidden = !p;
    $('pf-newlink').hidden = !p;
    $('pf-error').hidden = true;
    field(f, 'name').value = p?.name ?? '';
    field(f, 'email').value = p?.email ?? '';
    field(f, 'code').value = p?.code ?? '';
    field(f, 'rate').value = p?.rate ?? '';
    field(f, 'coupons').value = (p?.coupons ?? []).join('\n');
    field(f, 'note').value = p?.note ?? '';
    field(f, 'status').value = p?.status ?? 'active';
    f.hidden = false;
    field(f, 'name').focus();
  }
  $('add-partner').addEventListener('click', () => partnerForm());
  $('pf-cancel').addEventListener('click', () => { $('partner-form').hidden = true; });
  $('partner-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    const body = { name: field(f, 'name').value, email: field(f, 'email').value, code: field(f, 'code').value || undefined, rate: field(f, 'rate').value === '' ? null : Number(field(f, 'rate').value), coupons: field(f, 'coupons').value.split('\n').map((s) => s.trim()).filter(Boolean), note: field(f, 'note').value, status: field(f, 'status').value };
    try {
      if (editing) await api(`/partners/${editing.id}`, { method: 'PUT', body }); else await api('/partners', { method: 'POST', body });
      f.hidden = true;
      toast(editing ? 'Saved.' : 'Partner added. Copy their page link and send it to them.');
      await load('partners');
    } catch (err) { $('pf-error').textContent = err.message; $('pf-error').hidden = false; }
  });
  $('pf-newlink').addEventListener('click', async () => {
    if (!editing || !confirm(`Make a new page link for ${editing.name}? Their old page link stops working. Their referral link stays the same.`)) return;
    try {
      const { partner } = await api(`/partners/${editing.id}/new-link`, { method: 'POST' });
      await copy(`${base()}${partner.partnerPage}`, 'New page link copied. Send it to them.');
      $('partner-form').hidden = true;
      await load('partners');
    } catch (err) { $('pf-error').textContent = err.message; $('pf-error').hidden = false; }
  });
  $('pf-delete').addEventListener('click', async () => {
    if (!editing || !confirm(`Delete ${editing.name}? Their link stops working.`)) return;
    try { await api(`/partners/${editing.id}`, { method: 'DELETE' }); $('partner-form').hidden = true; await load('partners'); } catch (err) { $('pf-error').textContent = err.message; $('pf-error').hidden = false; }
  });

  // ---------- commissions ----------
  function renderCommissions() {
    $('commissions').replaceChildren(...state.commissions.map((c) => {
      const [cls, label] = STATUS[c.status] ?? ['', c.status];
      return el('tr', {},
        el('td', { text: day(c.at) }),
        el('td', { text: partnerName(c.partnerId) }),
        el('td', { class: 'mono', text: c.customer }),
        el('td', {}, c.kind === 'payment' ? `${c.description || 'Payment'} · ${c.rate}%` : c.description || 'Refund', el('span', { class: 'sub mono', text: c.invoice ?? '' })),
        el('td', { class: 'num', text: c.base ? money(c.base, c.currency) : '' }),
        el('td', { class: `num ${c.amount < 0 ? 'neg' : 'pos'}`, text: money(c.amount, c.currency) }),
        el('td', {}, pill(cls, c.status === 'on hold' ? `Until ${day(c.availableAt)}` : label)),
        el('td', { class: 'acts' }, c.kind === 'payment' && !['in payout', 'paid'].includes(c.status) ? el('button', { class: 'btn small danger', type: 'button', onclick: () => reverse(c), text: 'Reverse' }) : null));
    }));
    if (!state.commissions.length) $('commissions').append(el('tr', {}, el('td', { colspan: '8', class: 'mute', text: 'No commissions yet. They appear when a customer a partner sent pays through Stripe.' })));
  }
  async function reverse(c) {
    const reason = prompt(`Reverse ${money(c.amount, c.currency)} for ${partnerName(c.partnerId)}? Say why (the partner sees this):`, '');
    if (reason === null) return;
    try { await api(`/commissions/${c.id}/reverse`, { method: 'POST', body: { reason } }); toast('Reversed.'); await load('commissions'); } catch (e) { toast(e.message); }
  }

  // ---------- payouts ----------
  function renderPayouts() {
    $('payouts').replaceChildren(...state.payouts.map((p) => el('tr', {},
      el('td', { text: day(p.createdAt) }),
      el('td', { text: partnerName(p.partnerId) }),
      el('td', { text: p.details || 'No payout details yet' }),
      el('td', { class: 'num', text: money(p.amount, p.currency) }),
      el('td', {}, p.sentAt ? pill('paid', `Sent ${day(p.sentAt)}`) : pill('inpayout', 'To pay')),
      el('td', { class: 'acts' }, p.sentAt ? null : [
        el('button', { class: 'btn small', type: 'button', onclick: () => markSent(p), text: 'Mark as sent' }), ' ',
        el('button', { class: 'btn small danger', type: 'button', onclick: () => cancel(p), text: 'Cancel' })]))));
    if (!state.payouts.length) $('payouts').append(el('tr', {}, el('td', { colspan: '6', class: 'mute', text: 'No payouts yet.' })));
  }
  $('make-payouts').addEventListener('click', async () => {
    try {
      const { payouts } = await api('/payouts', { method: 'POST' });
      toast(payouts.length ? `${payouts.length} payout${payouts.length === 1 ? '' : 's'} ready to pay.` : 'Nothing is due yet, or no one has reached the minimum.');
      await load('payouts');
    } catch (e) { toast(e.message); }
  });
  async function markSent(p) {
    const note = prompt(`Mark ${money(p.amount, p.currency)} to ${partnerName(p.partnerId)} as sent? Add a reference if you like:`, '');
    if (note === null) return;
    try { await api(`/payouts/${p.id}`, { method: 'PATCH', body: { note } }); await load('payouts'); } catch (e) { toast(e.message); }
  }
  async function cancel(p) {
    if (!confirm('Cancel this payout? Its commissions go back to due.')) return;
    try { await api(`/payouts/${p.id}`, { method: 'DELETE' }); await load('payouts'); } catch (e) { toast(e.message); }
  }

  // ---------- settings ----------
  function renderSettings() {
    const s = state.settings;
    const f = $('settings-form');
    for (const k of ['program', 'siteUrl', 'rate', 'months', 'holdDays', 'cookieDays', 'param']) field(f, k).value = s[k];
    field(f, 'minPayout').value = s.minPayout / 100;
    field(f, 'openSignup').checked = s.openSignup;
    $('snippet-script').textContent = `<script src="${base()}/t.js" async></script>`;
    $('snippet-webhook').textContent = `${base()}/stripe/webhook`;
  }
  $('settings-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    $('settings-error').hidden = true;
    const body = { program: field(f, 'program').value, siteUrl: field(f, 'siteUrl').value, param: field(f, 'param').value, openSignup: field(f, 'openSignup').checked };
    for (const k of ['rate', 'months', 'holdDays', 'cookieDays']) body[k] = Number(field(f, k).value);
    body.minPayout = Math.round(Number(field(f, 'minPayout').value) * 100);
    try { await api('/settings', { method: 'PUT', body }); toast('Settings saved.'); await load('settings'); } catch (err) { $('settings-error').textContent = err.message; $('settings-error').hidden = false; }
  });

  load();
})();
