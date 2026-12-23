# Ecosystem platform (TASKS R2) - notes

Short working notes for the plugin platform that commerce, membership and course plugins need.

## 1. Payment gateway API

Found: payments are a core flow (`services/payments/payment-service.ts`, providers `stripe.ts` and `razorpay.ts`); plugins call `ctx.payments.checkout/getOrder/refund/cancelSubscription` (permissions `payments:checkout`, `payments:refund`) and get payment hooks for their own orders. A plugin could not provide a gateway.

Plan, one slice per PR:
1. **Done (branch `feat/plugin-payment-gateways`):** permission `payments:gateway`, `ctx.payments.gateway(info, { checkout, refund?, webhook? })`, host registry `services/payments/gateway-registry.ts` (list, run, removed on deactivate). Test `tests/unit/plugin-payment-gateways.test.ts`.
2. **Done (branch `feat/plugin-gateway-checkout`, test `tests/unit/plugin-gateway-checkout.test.ts`):** checkout through a gateway. One-time payments only; the order gets `provider = 'gateway'` and a new `gateway` column (added by `ensurePaymentTables`, `provider` is only VARCHAR(16)); session id stored as `<key>#<id>`; refunds of gateway orders refused until slice 4. Original plan: `ctx.payments.checkout({ gateway: '<slug>/<id>', ... })` creates the order row (provider = the gateway key), calls the gateway's `checkout` with the order id, amounts and return URLs, stores `sessionId`, returns `{ orderId, url }`. The `url` must be https. Currency must be in the gateway's list.
3. **Done (branch `feat/plugin-gateway-webhooks`, test `tests/integration/plugin-gateway-webhook.test.ts`):** events `paid | failed | expired` (refund events come with slice 4); a paid event also records a charge `<key>#<sessionId>` for slice 4. Original plan - Webhooks: public route `POST /api/v1/payments/gateways/:plugin/:id/webhook` (no session, raw body, size limit, rate limit). The host passes `{ headers (allowlisted), rawBody }` to the gateway's `webhook` handler, which checks the provider signature with its own secret and returns events `{ type: 'paid' | 'failed' | 'refunded', sessionId, amount? }`. The host maps them onto the order and fires the usual payment hooks for the owning plugin. Only events for orders made through that gateway are accepted.
4. Refunds through the gateway's `refund` handler; admin Payments screen shows the gateway name.
