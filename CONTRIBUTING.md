# Contributing to Tallyman

Thanks for helping. Tallyman works out what people are owed. Changes that keep every commission traceable to a real Stripe payment, and never pay twice, are the easiest to accept.

## Before you start

- **Bugs:** open an issue with the "Something's broken" form. Say what you did, what you expected and what you saw.
- **Ideas:** open an issue with the "Idea" form before writing code, so we can agree on the shape first.
- **Small fixes** (typos, docs, a clear bug) can go straight to a pull request.

## Working on the code

You need [Node.js](https://nodejs.org) 22 or newer. There's nothing to install: Tallyman uses only what comes with Node.

```bash
npm run dev     # the dashboard at http://localhost:8080
npm test        # run the tests (they use made-up Stripe events)
```

How it fits together:

| Path | What it does |
| --- | --- |
| `server.mjs` | The HTTP routes: the dashboard, partner pages, the tracking script and the Stripe webhook. |
| `src/store.js` | Partners, referrals, commissions and payouts, kept as JSON files. |
| `src/ledger.js` | Turns Stripe payments and refunds into commissions, and works out what is due. |
| `src/stripe.js` | Checks that webhooks really come from Stripe, and reads the events Tallyman needs. |
| `src/auth.js` | The dashboard password and sign-in sessions. |
| `site/app/` | Your dashboard: partners, commissions, payouts and settings. |
| `site/partner/` | Each partner's own page: their link, their numbers and what they're owed. |
| `site/t.js` | The tracking script you add to your website. |
| `test/` | Tests using Node's built-in test runner and made-up Stripe events. |

## Guidelines

- **Every cent traces back.** Each commission points to the Stripe invoice or refund it came from.
- **Never pay twice.** Stripe sends some events more than once; Tallyman counts each one once.
- **Tallyman never moves money.** It works out what's owed and makes a payout file; you pay through your own bank or PayPal.
- **No dependencies.** The server uses only Node; the pages use only the browser.
- **Plain language.** Messages and docs are read by people who aren't developers. Say what to do, not what went wrong inside.
- Add or update tests with your change, and run `npm test` before opening a pull request.

## Pull requests

Keep each one to a single change, describe what someone would see before and after, and add a screenshot for anything visual.

By contributing, you agree that your contribution is licensed under the [MIT licence](LICENSE).

## Be kind

Assume good intent, keep feedback about the work, and help newcomers. Harassment of any kind isn't welcome here.
