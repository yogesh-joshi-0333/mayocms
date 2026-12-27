# Payments (Stripe or Razorpay)

Mayo takes payments through your own Stripe account using Stripe's hosted Checkout page. Card details are typed on Stripe's site and never reach your server or any plugin.

## Razorpay (India)

Mayo uses Razorpay's hosted **Payment Links** page, so card and UPI details are typed on Razorpay's site.

1. In the Razorpay Dashboard, generate API keys. Start with test keys (`rzp_test_…`).
2. Add a webhook: `https://YOUR-SITE/api/v1/payments/webhooks/razorpay`, with a secret you choose and the events `payment_link.paid`, `payment_link.expired`, `payment_link.cancelled` and `refund.processed`.
3. Put them in the site's `.env` and restart:

```
RAZORPAY_KEY_ID=rzp_test_...
RAZORPAY_KEY_SECRET=...
RAZORPAY_WEBHOOK_SECRET=...
PAYMENTS_CURRENCIES=inr
SITE_URL=https://your-site.example
```

With only Razorpay keys set it is used automatically; with both gateways set, choose one with `PAYMENTS_PROVIDER=razorpay` or `stripe`. Orders are always refunded through the gateway that took them.

Limits: one-time payments only (no subscriptions yet), and the Razorpay page has no "cancel" link back to your site. Tested against Razorpay's documented API with a stand-in, not yet with a real Razorpay account.

## Stripe set up

1. In the Stripe Dashboard, copy your secret key. Start with a test key (`sk_test_…`).
2. Add a webhook endpoint: `https://YOUR-SITE/api/v1/payments/webhooks/stripe`, with these events:
   `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, `charge.refunded`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.paid`, `invoice.payment_failed`.
3. Put both secrets in the site's `.env` and restart:

```
STRIPE_SECRET_KEY=sk_test_...
STRIPE_WEBHOOK_SECRET=whsec_...
PAYMENTS_CURRENCIES=usd,eur,inr
# only if your Stripe account uses a custom Checkout domain:
# STRIPE_CHECKOUT_HOST=pay.example.com
SITE_URL=https://your-site.example
```

Mayo refuses to start a checkout unless both secrets are set, because without the webhook nothing could be delivered. To test locally: `stripe listen --forward-to localhost:4444/api/v1/payments/webhooks/stripe`.

The secrets live only in the environment: not in the database, the admin, site exports or plugins.

## Using it from a plugin

Permissions: `payments:checkout` (start checkouts, read own orders), `payments:refund` (refund or cancel own orders), and `hooks:<name>` for each payment hook.

```js
const { url } = await ctx.payments.checkout({
  reference: 'course-42',
  currency: 'usd',
  items: [{ name: 'Astro course', amount: 4900, quantity: 1 }], // cents
  userId: req.user.id,
  successPath: '/thanks',
  cancelPath: '/courses',
});
// send the visitor to url

ctx.hooks.on('payment_succeeded', async ({ orderId, reference, userId }) => {
  // give access here, and only here
});
```

**Rules for plugin authors**

- Calculate prices on the server from your own data. Never pass an amount that came from the browser.
- Deliver only from `payment_succeeded`. The success page is just a page: anyone can open it.
- Make delivery safe to run twice (check whether the user already has the course). Hooks are delivered **at least once**: if your plugin is off, crashes or your handler throws, Mayo tries again for days. Each payload has an `eventId` you can remember.
- The account email is filled into Stripe's page only when `userId` is the signed-in visitor making the request.
- A visitor can start 20 checkouts a minute per plugin.

| Hook | Payload |
|---|---|
| `payment_succeeded` | `{ orderId, reference, kind, currency, amountTotal, userId, metadata }` |
| `payment_failed` | `{ orderId, reference, reason, userId }` |
| `payment_refunded` | `{ orderId, reference, refundedAmount, amountTotal, currency }` |
| `subscription_renewed` | `{ orderId, reference, userId, amount, currency }` |
| `subscription_updated`, `subscription_canceled` | `{ orderId, reference, userId, status, cancelAtPeriodEnd }` |
| `subscription_payment_failed` | `{ orderId, reference, userId }` |

A cancelled subscription keeps `status: "active"` until the paid period ends. The order then has `cancelAtPeriodEnd: true`, so check that rather than the status to tell "cancelling" from "running".

Each hook goes only to the plugin that created the order.

## Refunds

A refund applies to the latest payment that still has money left on it (a subscription has one payment per period; refund again for an earlier one). One refund per payment runs at a time. Refunds made in the Stripe Dashboard are picked up by the webhook.

## Admin API

Needs `payments:manage` (admins and super-admins).

- `GET /api/v1/payments/status`
- `GET /api/v1/payments/orders?status=&plugin=&limit=&offset=`, `GET /api/v1/payments/orders/:id`
- `POST /api/v1/payments/orders/:id/refund` with `{ "amount": 500 }` or `{}` for the rest
- `POST /api/v1/payments/orders/:id/cancel-subscription` (ends at the end of the paid period)
- `GET /api/v1/payments/unmatched` lists refunds that wait for a payment this site does not know; `POST /api/v1/payments/unmatched/:paymentIntent/dismiss` removes one (logged)

## Safety design

- Prices, currency and totals are validated and stored on the server before Stripe is called.
- A webhook must carry a valid signature and a timestamp under 5 minutes old, and each event is processed once.
- An order is marked paid only if the paid amount, currency, mode and session match what was stored; otherwise it is flagged and nothing is delivered.
- Test-mode events cannot change live orders, and the reverse.
- Order changes are recorded in an audit table (`mayo_payment_log`).
- If anything fails while handling an event, Stripe is told so and sends it again; nothing is half-applied.
- Zero-decimal currencies (JPY and others) use whole units as the amount, as Stripe does.
