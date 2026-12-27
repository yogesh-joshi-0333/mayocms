/**
 * @module routes/payments.ts
 * @description `/api/v1/payments`: the Stripe webhook endpoint and the admin order screens.
 *
 * The webhook is the only thing that can mark an order paid. It needs the RAW body (app.ts parses
 * this one path with express.raw), a valid signature and a recent timestamp.
 */

import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { getDatabase } from '../db/client.js';
import { getEnvConfig } from '../config/env.js';
import { requirePermission } from '../middleware/auth.js';
import { createRateLimiter } from '../middleware/rate-limit.js';
import {
  cancelOrderSubscription,
  ensurePaymentPermission,
  getOrder,
  handleGatewayWebhook,
  handleRazorpayEvent,
  handleStripeEvent,
  type RazorpayEvent,
  listOrders,
  PaymentError,
  paymentsStatus,
  refundOrder,
  type StripeEvent,
  listUnmatchedRefunds,
  dismissUnmatchedRefund,
} from '../services/payments/payment-service.js';
import { verifyStripeSignature, WebhookSignatureError } from '../services/payments/stripe.js';
import { razorpaySignatureOk } from '../services/payments/razorpay.js';
import { API_VERSION } from '../http/api-version.js';

const meta = () => ({ timestamp: new Date().toISOString(), version: API_VERSION });

function handle(fn: (req: Request, res: Response) => Promise<void>) {
  return (req: Request, res: Response, next: NextFunction): void => {
    fn(req, res).catch((err: unknown) => {
      if (err instanceof PaymentError) {
        res.status(err.httpStatus).json({ success: false, error: { code: err.code, message: err.message, httpStatus: err.httpStatus }, meta: meta() });
        return;
      }
      next(err);
    });
  };
}

export function paymentsRouter(): Router {
  const router = Router();

  // Plugin gateway → Mayo (TASKS R2.1). No cookies, no CSRF; the gateway's own webhook handler checks
  // the provider's signature on the raw body. Only orders made through that gateway can change.
  router.post(
    '/gateways/:plugin/:id/webhook',
    createRateLimiter({ name: 'payments-gateway-webhook', max: 300, windowMs: 60_000 }),
    handle(async (req, res) => {
      const plugin = String(req.params.plugin ?? '');
      const id = String(req.params.id ?? '');
      if (!/^[a-z0-9][a-z0-9-]{0,99}$/.test(plugin) || !/^[a-z0-9][a-z0-9_-]{0,39}$/.test(id)) throw new PaymentError('UNKNOWN_GATEWAY', 'No such payment gateway webhook.', 404);
      if (!Buffer.isBuffer(req.body)) throw new PaymentError('INVALID_BODY', 'Expected a raw body.', 400);
      const result = await handleGatewayWebhook(getDatabase(), `${plugin}/${id}`, { rawBody: req.body, headers: req.headers });
      res.status(200).json({ success: true, data: result, meta: meta() });
    })
  );

  // Razorpay → Mayo. No cookies, no CSRF; trust comes from the signature only.
  router.post(
    '/webhooks/razorpay',
    createRateLimiter({ name: 'payments-webhook', max: 600, windowMs: 60_000 }),
    handle(async (req, res) => {
      const secret = getEnvConfig().RAZORPAY_WEBHOOK_SECRET;
      const fail = (status: number, code: string, message: string) =>
        void res.status(status).json({ success: false, error: { code, message, httpStatus: status }, meta: meta() });
      if (!secret) return fail(503, 'PAYMENTS_NOT_CONFIGURED', 'Webhook secret is not configured.');
      if (!Buffer.isBuffer(req.body)) return fail(400, 'INVALID_BODY', 'Expected a raw JSON body.');
      if (!razorpaySignatureOk(req.body, req.get('x-razorpay-signature'), secret)) return fail(400, 'INVALID_SIGNATURE', 'Signature check failed.');
      let event: RazorpayEvent;
      try {
        event = JSON.parse(req.body.toString('utf8')) as RazorpayEvent;
      } catch {
        throw new PaymentError('INVALID_EVENT', 'Malformed event.', 400);
      }
      const result = await handleRazorpayEvent(getDatabase(), req.get('x-razorpay-event-id') ?? '', event);
      res.status(200).json({ success: true, data: { result }, meta: meta() });
    })
  );

  // Stripe → Mayo. No cookies, no CSRF; trust comes from the signature only.
  router.post(
    '/webhooks/stripe',
    createRateLimiter({ name: 'payments-webhook', max: 600, windowMs: 60_000 }),
    handle(async (req, res) => {
      const secret = getEnvConfig().STRIPE_WEBHOOK_SECRET;
      if (!secret) {
        res.status(503).json({ success: false, error: { code: 'PAYMENTS_NOT_CONFIGURED', message: 'Webhook secret is not configured.', httpStatus: 503 }, meta: meta() });
        return;
      }
      if (!Buffer.isBuffer(req.body)) {
        res.status(400).json({ success: false, error: { code: 'INVALID_BODY', message: 'Expected a raw JSON body.', httpStatus: 400 }, meta: meta() });
        return;
      }
      try {
        verifyStripeSignature(req.body, req.get('stripe-signature'), secret);
      } catch (err) {
        if (err instanceof WebhookSignatureError) {
          // One generic answer: do not tell a caller which check failed.
          res.status(400).json({ success: false, error: { code: 'INVALID_SIGNATURE', message: 'Signature check failed.', httpStatus: 400 }, meta: meta() });
          return;
        }
        throw err;
      }
      let event: StripeEvent;
      try {
        event = JSON.parse(req.body.toString('utf8')) as StripeEvent;
      } catch {
        throw new PaymentError('INVALID_EVENT', 'Malformed event.', 400);
      }
      const result = await handleStripeEvent(getDatabase(), event);
      res.status(200).json({ received: true, result });
    })
  );

  // Admin screens.
  // The permission is created on first use (existing sites need no migration).
  router.use((_req: Request, _res: Response, next: NextFunction) => {
    ensurePaymentPermission(getDatabase()).then(() => next(), next);
  });
  router.use(requirePermission('payments:manage'));

  router.get(
    '/status',
    handle(async (_req, res) => {
      res.json({ success: true, data: paymentsStatus(), meta: meta() });
    })
  );

  router.get(
    '/orders',
    handle(async (req, res) => {
      const q = z.object({ status: z.string().max(24).optional(), plugin: z.string().max(64).optional(), limit: z.coerce.number().optional(), offset: z.coerce.number().optional() }).safeParse(req.query);
      if (!q.success) throw new PaymentError('INVALID_QUERY', 'Invalid query.', 400);
      res.json({ success: true, data: await listOrders(getDatabase(), q.data), meta: meta() });
    })
  );

  router.get(
    '/orders/:id',
    handle(async (req, res) => {
      const order = await getOrder(getDatabase(), String(req.params.id));
      if (!order) throw new PaymentError('ORDER_NOT_FOUND', 'Order not found.', 404);
      res.json({ success: true, data: { order }, meta: meta() });
    })
  );

  router.post(
    '/orders/:id/refund',
    handle(async (req, res) => {
      const body = z.object({ amount: z.number().int().min(1).optional() }).strict().safeParse(req.body ?? {});
      if (!body.success) throw new PaymentError('INVALID_AMOUNT', 'amount must be a whole number in the currency\'s smallest unit.', 400);
      const actor = `user:${req.userSession!.user.id}`;
      const order = await refundOrder(getDatabase(), String(req.params.id), body.data.amount, actor);
      res.json({ success: true, data: { order }, meta: meta() });
    })
  );

  router.get(
    '/unmatched',
    handle(async (_req, res) => {
      res.json({ success: true, data: { refunds: await listUnmatchedRefunds(getDatabase()) }, meta: meta() });
    })
  );

  router.post(
    '/unmatched/:paymentIntent/dismiss',
    handle(async (req, res) => {
      await dismissUnmatchedRefund(getDatabase(), String(req.params.paymentIntent), `user:${req.userSession!.user.id}`);
      res.json({ success: true, data: { dismissed: true }, meta: meta() });
    })
  );

  router.post(
    '/orders/:id/cancel-subscription',
    handle(async (req, res) => {
      const order = await cancelOrderSubscription(getDatabase(), String(req.params.id), `user:${req.userSession!.user.id}`);
      res.json({ success: true, data: { order }, meta: meta() });
    })
  );

  return router;
}
