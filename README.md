<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="assets/brand/tallyman-logo-on-light.svg">
    <img src="assets/brand/tallyman-logo.svg" alt="Tallyman" width="260">
  </picture>
</p>

<p align="center"><b>An affiliate program for your SaaS, without the spreadsheet.</b><br>Referral links and a page for each partner, commissions worked out from real Stripe payments (upgrades and refunds included), and payouts you approve. You host it.</p>

<p align="center">
  <a href="#install-it"><b>Install it</b></a> ·
  <a href="https://amancollective.github.io/tallyman/partner/#demo">See a partner's page</a> ·
  <a href="#how-commissions-work">How commissions work</a> ·
  <a href="https://amancollective.github.io/tallyman/">Website</a>
</p>

![The Tallyman dashboard: money due to partners, on hold and paid out, and a list of commissions from Stripe payments, with one refund taken back.](docs/example.png)

## What it does

Your happiest customers and a few creators would send you sign-ups for a cut. Tracking who sent whom, and what each is owed this month, turns into a spreadsheet nobody wants. Tallyman does that part.

- **Links that stick.** Each partner gets a link like `yoursaas.com/?ref=maya`. A small script on your site remembers it for 60 days (or what you choose).
- **Commissions from real payments.** Tallyman listens to your Stripe account. When a customer a partner sent pays, the partner earns their percentage of that payment. Upgrades earn more, and refunds take it back.
- **Coupon codes count too.** Give a partner their own Stripe promotion code, and anyone who uses it is credited to them, even without the link.
- **A page for each partner.** Their link, clicks, customers, and what's on hold, ready and paid. They add their own payout details there. [See an example](https://amancollective.github.io/tallyman/partner/#demo).
- **Payouts you approve.** Commissions wait out a hold period, so refunds can come in first. Then one click gathers what's due into a payout per partner, with a file for PayPal, Wise or your bank. **Tallyman never moves money itself.**
- **No cut of your revenue,** and no per-partner fees. It's yours.

## Install it

You need a server that's always on, so Stripe can reach it. Pick one way:

### On Render

1. Fork this repository on GitHub.
2. In [Render](https://render.com), click **New**, then **Blueprint**, and pick your fork. Render reads `render.yaml` and sets everything up, with a small disk for your data. The disk needs a paid plan; on the free plan everything would be lost each time the app restarts.
3. When Render asks for `STRIPE_WEBHOOK_SECRET`, leave it empty for now. You'll get it in step 2 of [Connect your site and Stripe](#connect-your-site-and-stripe). `TALLYMAN_PUBLIC_URL` is optional: your Tallyman address, if you give it its own domain.
4. Open your app's address and sign in. The password is the `TALLYMAN_PASSWORD` value Render made for you, under **Environment**.

### With Docker

```bash
docker build -t tallyman .
docker run -d -p 8080:8080 -v tallyman-data:/data \
  -e TALLYMAN_PASSWORD=choose-a-long-password \
  -e STRIPE_WEBHOOK_SECRET=whsec_... \
  -e TALLYMAN_PUBLIC_URL=https://partners.yoursaas.com \
  tallyman
```

Put it behind HTTPS, for example with Caddy or your host's load balancer.

### On your own computer, to try it

You need [Node.js](https://nodejs.org) 22 or newer. There's nothing to install.

```bash
git clone https://github.com/amancollective/tallyman.git
cd tallyman
npm run dev      # open http://localhost:8080
```

To send it Stripe test events while it runs on your computer, use the [Stripe CLI](https://docs.stripe.com/stripe-cli): `stripe listen --forward-to localhost:8080/stripe/webhook`, and put the `whsec_` secret it prints in `STRIPE_WEBHOOK_SECRET`.

## Connect your site and Stripe

The dashboard's **Settings** page shows each of these with your own addresses filled in.

1. **Add the tracking script** to every page of your website, just before `</body>`:

   ```html
   <script src="https://partners.yoursaas.com/t.js" async></script>
   ```

   It remembers a partner's code in a cookie on your own domain, counts the click, and gives your pages `window.tallyman.ref()`. It stores nothing else and doesn't follow people around your site. If your app lives on a subdomain (like `app.yoursaas.com`), add `data-domain="yoursaas.com"` to the script tag so the code is shared.

2. **Add a webhook in Stripe.** In the Stripe Dashboard, go to **Developers**, **Webhooks**, add an endpoint at `https://partners.yoursaas.com/stripe/webhook`, and choose these events: `checkout.session.completed`, `invoice.paid`, `charge.refunded` and `customer.updated`. Copy its **signing secret** (it starts `whsec_`) into `STRIPE_WEBHOOK_SECRET` and restart Tallyman.

3. **Tell Stripe who sent each new customer.** Pick whichever fits how you take sign-ups:

   - **Stripe Checkout:** pass the code as `client_reference_id` when you create the Checkout Session. Read it in the browser with `window.tallyman.ref()` and send it to your server along with the rest of the sign-up.

     ```js
     const session = await stripe.checkout.sessions.create({
       // ...your usual settings...
       client_reference_id: refFromTheBrowser || undefined,
     });
     ```

   - **Your own sign-up form:** when you create the Stripe customer, add `metadata: { tallyman_ref: refFromTheBrowser }`.
   - **From your own server:** call Tallyman's API with the key in `TALLYMAN_API_KEY`:

     ```bash
     curl -X POST https://partners.yoursaas.com/api/referrals \
       -H "Authorization: Bearer $TALLYMAN_API_KEY" \
       -H "Content-Type: application/json" \
       -d '{"customer":"cus_123...","ref":"maya"}'
     ```

4. **Add your partners** in the dashboard, then click **Copy their page link** and send it to each one. Their page has their referral link.

## How commissions work

- **Who gets credit:** the first partner to send a customer keeps them. A later link or coupon doesn't take them away.
- **How much:** your program rate (20% unless you change it), or a partner's own rate, of each payment the customer makes, before tax.
- **For how long:** 12 months of payments per customer unless you change it. Set it to 0 to pay for as long as they're a customer.
- **Refunds:** a refund takes back commission in proportion. A half refund takes back half.
- **Hold:** each commission waits 30 days (or what you choose) before it can be paid, so most refunds land before you pay.
- **Payouts:** on **Payouts**, click **Gather what's due**. Each partner whose ready commissions reach your minimum ($50 unless you change it) gets one payout. Pay them yourself, then click **Mark as sent**. Download the payout file for a PayPal, Wise or bank batch.
- **Mistakes:** to cancel a commission, click **Reverse**. Tallyman adds an opposite line with your reason, rather than deleting anything, so the record stays complete.

Stripe sometimes sends the same event twice. Tallyman counts each one once.

## Settings

| Setting | What it does |
| --- | --- |
| `TALLYMAN_PASSWORD` | Your dashboard password. Without it, the dashboard only opens on the computer running Tallyman. |
| `STRIPE_WEBHOOK_SECRET` | Your Stripe webhook's signing secret, so Tallyman only counts events that really come from Stripe. |
| `TALLYMAN_API_KEY` | Optional. A long random key your server uses to call `/api/referrals`. |
| `TALLYMAN_PUBLIC_URL` | The address people reach Tallyman at, like `https://partners.yoursaas.com`. |
| `TALLYMAN_DATA_DIR` | Where everything is kept. `./data` if not set. Back this folder up. |
| `TALLYMAN_TRUST_PROXY` | Set to `1` behind a proxy such as Render's. |
| `TALLYMAN_IGNORE_TEST_EVENTS` | Set to `1` to ignore Stripe test-mode events. |
| `TALLYMAN_SECRET` | Signs sign-in cookies. Made for you and kept in the data folder if not set. |
| `HOST`, `PORT` | Where to listen. `127.0.0.1:8080` if not set; use `HOST=0.0.0.0` on a server. |

The program rate, months, hold, minimum payout, link parameter and whether people can apply to be partners are set in the dashboard, under **Settings**.

## What partners see, and what they don't

Partners see their own link, clicks, customers and commissions. Customers show as shortened Stripe IDs, like `cus_Nor…h123`, never names or emails. A partner can only change their own payout details. If a partner's page link leaks, click **Edit** on that partner, then **Make a new page link**. The old page link stops working; their referral link stays the same.

## Limits

- **Stripe only.** Tallyman counts payments from Stripe. Paddle, Lemon Squeezy and others aren't supported.
- **One program.** Every partner is in the same program, though each can have their own rate.
- **Multiple currencies** are counted separately. Each payout is in one currency.

## Making changes

```bash
npm test     # the tests use made-up Stripe events, so they need no Stripe account
```

The server is `server.mjs`; the commission rules are in `src/ledger.js`; the pages are in `site/`. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Want help?

Tallyman is made by **Aman Dudeja**. If you'd like it set up for your SaaS, or your partner program designed and launched, get in touch at **[amandudeja.com](https://amandudeja.com)**.

## Licence

Tallyman is released under the [MIT licence](LICENSE). You can use it, change it and build it into your own product, including a paid one. We chose MIT because a partner program is part of how a business runs, and you shouldn't have to think twice about adapting it.

The fonts are under the SIL Open Font Licence (see [site/fonts](site/fonts/README.md)). The example partners and customers are made up. The Tallyman name and logo identify this project; see [docs/brand.md](docs/brand.md) for how to use them.

## Contributing

Bug reports, ideas and fixes are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md).
