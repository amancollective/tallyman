// Tallyman's tracking script. Add it to every page of your website:
//   <script src="https://partners.yoursaas.com/t.js" async></script>
// When someone arrives through a partner's link (?ref=maya), it remembers the
// code in a first-party cookie, counts the click, and lets your sign-up page read
// it with window.tallyman.ref(), to pass to Stripe Checkout as client_reference_id.
// It stores nothing else and doesn't track people around your site.
(() => {
  const S = __SETTINGS__;
  const me = document.currentScript;
  const base = me ? new URL('.', me.src).href : '';
  const NAME = 'tallyman_ref';
  const read = () => {
    const m = document.cookie.match(/(?:^|;\s*)tallyman_ref=([a-z0-9_-]{2,40})/);
    return m ? m[1] : null;
  };
  const code = new URLSearchParams(location.search).get(S.param);
  // The first partner to send someone keeps them, so a later link doesn't replace the code.
  if (code && /^[a-zA-Z0-9_-]{2,40}$/.test(code) && !read()) {
    const domain = me && me.getAttribute('data-domain') ? `; domain=${me.getAttribute('data-domain')}` : '';
    document.cookie = `${NAME}=${code.toLowerCase()}; max-age=${S.days * 86400}; path=/; samesite=lax${location.protocol === 'https:' ? '; secure' : ''}${domain}`;
    if (base) fetch(`${base}api/click`, { method: 'POST', mode: 'cors', keepalive: true, headers: { 'Content-Type': 'text/plain' }, body: code.toLowerCase() }).catch(() => {});
  }
  window.tallyman = { ref: read };
})();
