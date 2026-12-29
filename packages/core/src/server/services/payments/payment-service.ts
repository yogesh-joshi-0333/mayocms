/**
 * @module services/payments/payment-service.ts
 * @description Core payments (Plugin Platform v2, P2): orders, Stripe Checkout, webhooks, refunds.
 *
 * Money rules (do not weaken):
 * - Prices, totals and currency are decided here on the server from the plugin's validated input and
 *   stored with the order. A browser, a success page or a plugin never marks anything paid.
 * - Only a verified webhook from the gateway (Stripe or Razorpay) fulfils an order, and only after the paid amount and currency match
 *   the order and the event's live/test mode matches the key's mode.
 * - An event id is recorded in the same transaction as its changes: a failure leaves no record, so
 *   Stripe retries; a redelivery changes nothing. Every change locks the order row first.
 * - Plugin hooks are written to an outbox in that transaction and retried until the plugin's handler
 *   succeeds (at least once: handlers must tolerate a repeat).
 * - Orders move through a fixed state machine, so a second event cannot fulfil twice.
 * - Plugins see and change only their own orders; the owning plugin alone receives its payment hooks.
 * - Secrets are read from the environment only. Logs and hooks never carry card data or secrets.
 */

import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { DatabaseConnection } from '../../db/client.js';
import { getEnvConfig } from '../../config/env.js';
import { inTransaction, sqlFor, type Sql } from '../schema/model-service.js';
import { pluginEngine } from '../plugins/plugin-engine.js';
import { ensurePaymentTables } from './tables.js';
import { keyMode, StripeClient, StripeError, type StripeCheckoutSession } from './stripe.js';
import { getPaymentGateway, listPaymentGateways, runPaymentGateway } from './gateway-registry.js';
import { isRazorpayCheckoutHost, RazorpayClient, RazorpayError, razorpayKeyMode } from './razorpay.js';

// ---------------------------------------------------------------------------------------------
// Errors and types

export class PaymentError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly httpStatus = 400
  ) {
    super(message);
    this.name = 'PaymentError';
  }
}

export type OrderStatus = 'pending' | 'paid' | 'failed' | 'expired' | 'flagged' | 'refunded' | 'partially_refunded';
export type OrderKind = 'payment' | 'subscription';

/** Allowed order status changes. Anything else is ignored (an event that arrives twice or out of order). */
const TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  pending: ['paid', 'failed', 'expired', 'flagged'],
  paid: ['partially_refunded', 'refunded'],
  partially_refunded: ['partially_refunded', 'refunded'],
  failed: ['paid', 'flagged'], // a late async payment can still succeed
  expired: [],
  flagged: ['partially_refunded', 'refunded'], // money was taken but nothing delivered: it can be refunded
  refunded: ['partially_refunded'], // a subscription renewal after a full refund
};

export interface OrderItem {
  name: string;
  description?: string;
  /** Unit price in the currency's smallest unit (cents). */
  amount: number;
  quantity: number;
}

export interface Order {
  id: string;
  plugin: string;
  reference: string | null;
  status: OrderStatus;
  kind: OrderKind;
  livemode: boolean;
  currency: string;
  amountTotal: number;
  refundedAmount: number;
  items: OrderItem[];
  metadata: Record<string, string>;
  userId: string | null;
  subscriptionStatus: string | null;
  /** Cancelled, but still running until the paid period ends. */
  cancelAtPeriodEnd: boolean;
  createdAt: string;
  paidAt: string | null;
}

export interface AdminOrder extends Order {
  provider: string;
  /** "<plugin>/<id>" when the order was made through a plugin gateway (provider 'gateway'). */
  gateway: string | null;
  customerEmail: string | null;
  providerSessionId: string | null;
  providerPaymentIntent: string | null;
  providerSubscriptionId: string | null;
}

// ---------------------------------------------------------------------------------------------
// Provider (Stripe in production, a fake in tests)

export interface CheckoutRequest {
  orderId: string;
  kind: OrderKind;
  currency: string;
  items: OrderItem[];
  recurringInterval?: 'day' | 'week' | 'month' | 'year';
  successUrl: string;
  cancelUrl: string;
  customerEmail?: string;
}

export interface PaymentProvider {
  readonly name: string;
  readonly mode: 'test' | 'live';
  createCheckout(req: CheckoutRequest): Promise<{ sessionId: string; url: string }>;
  refund(req: { paymentIntent: string; amount: number; orderId: string; idempotencyKey: string }): Promise<{ id: string }>;
  cancelSubscription(req: { subscriptionId: string; idempotencyKey: string }): Promise<void>;
  /** The PaymentIntent that paid a subscription invoice (events do not always carry it), or null. */
  invoicePaymentIntent(invoiceId: string): Promise<string | null>;
  /** Current state of a checkout session at the provider (used to reconcile a lost webhook). Optional. */
  retrieveSession?(sessionId: string): Promise<StripeCheckoutSession>;
}

class RazorpayProvider implements PaymentProvider {
  readonly name = 'razorpay';
  constructor(private readonly client: RazorpayClient) {}
  get mode() {
    return this.client.mode;
  }

  async createCheckout(req: CheckoutRequest) {
    if (req.kind === 'subscription') throw new PaymentError('SUBSCRIPTIONS_NOT_SUPPORTED', 'Subscriptions are not available with Razorpay yet. Use one-time payments.', 400);
    try {
      // A payment link takes one total; the lines are listed in its description.
      const link = await this.client.createPaymentLink({
        amount: req.items.reduce((sum, i) => sum + i.amount * i.quantity, 0),
        currency: req.currency.toUpperCase(),
        accept_partial: false,
        reference_id: req.orderId,
        description: req.items.map((i) => `${i.quantity} x ${i.name}`).join(', ').slice(0, 2048),
        ...(req.customerEmail ? { customer: { email: req.customerEmail } } : {}),
        notes: { order_id: req.orderId },
        callback_url: req.successUrl,
        callback_method: 'get',
      });
      const target = link.short_url ? new URL(link.short_url) : null;
      if (!link.id || !target || target.protocol !== 'https:' || !isRazorpayCheckoutHost(target.hostname)) {
        throw new RazorpayError('Unexpected checkout URL from Razorpay.', 502, 'bad_response');
      }
      return { sessionId: link.id, url: target.href };
    } catch (err) {
      throw toPaymentError(err);
    }
  }

  async refund(req: { paymentIntent: string; amount: number; orderId: string; idempotencyKey: string }) {
    try {
      const receipt = req.idempotencyKey.slice(0, 40);
      const r = await this.client.refundPayment(req.paymentIntent, { amount: req.amount, receipt, notes: { order_id: req.orderId } }, receipt);
      return { id: r.id };
    } catch (err) {
      throw toPaymentError(err);
    }
  }

  async cancelSubscription(): Promise<void> {
    throw new PaymentError('SUBSCRIPTIONS_NOT_SUPPORTED', 'Subscriptions are not available with Razorpay yet.', 400);
  }

  async invoicePaymentIntent() {
    return null;
  }
}

class StripeProvider implements PaymentProvider {
  readonly name = 'stripe';
  constructor(private readonly client: StripeClient) {}
  get mode() {
    return this.client.mode;
  }

  async createCheckout(req: CheckoutRequest) {
    const isSub = req.kind === 'subscription';
    const metadata = { order_id: req.orderId };
    const params: Record<string, unknown> = {
      mode: req.kind,
      client_reference_id: req.orderId,
      success_url: req.successUrl,
      cancel_url: req.cancelUrl,
      // Only the order id travels to Stripe; everything else is looked up locally.
      metadata,
      line_items: req.items.map((i) => ({
        quantity: i.quantity,
        price_data: {
          currency: req.currency,
          unit_amount: i.amount,
          product_data: { name: i.name, ...(i.description ? { description: i.description } : {}) },
          ...(isSub ? { recurring: { interval: req.recurringInterval } } : {}),
        },
      })),
      ...(isSub ? { subscription_data: { metadata } } : { payment_intent_data: { metadata } }),
      ...(req.customerEmail ? { customer_email: req.customerEmail } : {}),
    };
    try {
      const session = await this.client.createCheckoutSession(params, `mayo-checkout-${req.orderId}`);
      if (!session.id || !session.url) throw new StripeError('Stripe did not return a checkout URL.', 502, 'bad_response');
      // Only ever send the customer to Stripe's checkout host (or the owner's Stripe custom domain).
      const target = new URL(session.url);
      const custom = getEnvConfig().STRIPE_CHECKOUT_HOST.toLowerCase();
      if (target.protocol !== 'https:' || (target.hostname !== 'checkout.stripe.com' && target.hostname !== custom)) {
        throw new StripeError('Unexpected checkout URL from Stripe.', 502, 'bad_response');
      }
      return { sessionId: session.id, url: session.url };
    } catch (err) {
      throw toPaymentError(err);
    }
  }

  async refund(req: { paymentIntent: string; amount: number; orderId: string; idempotencyKey: string }) {
    try {
      const r = await this.client.createRefund({ payment_intent: req.paymentIntent, amount: req.amount, metadata: { order_id: req.orderId } }, req.idempotencyKey);
      return { id: r.id };
    } catch (err) {
      throw toPaymentError(err);
    }
  }

  async cancelSubscription(req: { subscriptionId: string; idempotencyKey: string }) {
    try {
      await this.client.cancelSubscription(req.subscriptionId, req.idempotencyKey);
    } catch (err) {
      throw toPaymentError(err);
    }
  }

  async invoicePaymentIntent(invoiceId: string) {
    try {
      return await this.client.invoicePaymentIntent(invoiceId);
    } catch (err) {
      throw toPaymentError(err);
    }
  }

  async retrieveSession(sessionId: string) {
    try {
      return await this.client.retrieveCheckoutSession(sessionId);
    } catch (err) {
      throw toPaymentError(err);
    }
  }
}

function toPaymentError(err: unknown): PaymentError {
  if (err instanceof PaymentError) return err;
  if (err instanceof StripeError || err instanceof RazorpayError) return new PaymentError('PROVIDER_ERROR', err.message, err.status >= 400 && err.status < 500 && err.status !== 401 ? 400 : 502);
  return new PaymentError('PROVIDER_ERROR', 'The payment provider failed.', 502);
}

// One override per process (tests, or another provider later); the Astro bundle never calls this.
const GLOBAL_KEY = '__mayo_payment_provider__';
const g = globalThis as unknown as Record<string, PaymentProvider | null | undefined>;

export function setPaymentProvider(provider: PaymentProvider | null): void {
  g[GLOBAL_KEY] = provider;
}

export type ProviderName = 'stripe' | 'razorpay';

/** The gateway new checkouts use: PAYMENTS_PROVIDER, else the one whose keys are set (Stripe first). */
function activeName(): ProviderName {
  const env = getEnvConfig();
  return env.PAYMENTS_PROVIDER || (!keyMode(env.STRIPE_SECRET_KEY) && razorpayKeyMode(env.RAZORPAY_KEY_ID) ? 'razorpay' : 'stripe');
}

/** Built-in gateways whose keys (and webhook secret) are set, without secrets. A test override counts as the only one. */
export function configuredBuiltinProviders(): Array<{ name: string; mode: 'test' | 'live' }> {
  const override = g[GLOBAL_KEY];
  if (override) return [{ name: override.name, mode: override.mode }];
  const env = getEnvConfig();
  const out: Array<{ name: string; mode: 'test' | 'live' }> = [];
  const sm = keyMode(env.STRIPE_SECRET_KEY);
  if (sm && env.STRIPE_WEBHOOK_SECRET) out.push({ name: 'stripe', mode: sm });
  const rm = env.RAZORPAY_KEY_SECRET && env.RAZORPAY_WEBHOOK_SECRET ? razorpayKeyMode(env.RAZORPAY_KEY_ID) : null;
  if (rm) out.push({ name: 'razorpay', mode: rm });
  return out;
}

/** Currencies checkouts may use on this site (PAYMENTS_CURRENCIES), lower case. */
export function enabledCurrencies(): string[] {
  const codes = getEnvConfig().PAYMENTS_CURRENCIES.split(',').map((c) => c.trim().toLowerCase());
  return [...new Set(codes.filter(Boolean))];
}

export function paymentsStatus(): { configured: boolean; provider: string; mode: 'test' | 'live' | null; webhookConfigured: boolean } {
  const override = g[GLOBAL_KEY];
  if (override) return { configured: true, provider: override.name, mode: override.mode, webhookConfigured: true };
  const env = getEnvConfig();
  const provider = activeName();
  const mode = provider === 'razorpay' ? (env.RAZORPAY_KEY_SECRET ? razorpayKeyMode(env.RAZORPAY_KEY_ID) : null) : keyMode(env.STRIPE_SECRET_KEY);
  return { configured: Boolean(mode), provider, mode, webhookConfigured: Boolean(provider === 'razorpay' ? env.RAZORPAY_WEBHOOK_SECRET : env.STRIPE_WEBHOOK_SECRET) };
}

/** A gateway by name: orders are refunded, and webhooks handled, by the gateway that took the payment. */
export function getPaymentProvider(name: ProviderName = activeName()): PaymentProvider {
  const override = g[GLOBAL_KEY];
  if (override) return override;
  const env = getEnvConfig();
  const missing = (keys: string) => new PaymentError('PAYMENTS_NOT_CONFIGURED', `Payments are not set up: add ${keys} to the site's .env.`, 503);
  // Without webhooks nothing could ever be fulfilled: refuse to take money.
  if (name === 'razorpay') {
    if (!razorpayKeyMode(env.RAZORPAY_KEY_ID) || !env.RAZORPAY_KEY_SECRET) throw missing('RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET (and RAZORPAY_WEBHOOK_SECRET)');
    if (!env.RAZORPAY_WEBHOOK_SECRET) throw missing('RAZORPAY_WEBHOOK_SECRET');
    return new RazorpayProvider(new RazorpayClient({ keyId: env.RAZORPAY_KEY_ID, keySecret: env.RAZORPAY_KEY_SECRET }));
  }
  if (!keyMode(env.STRIPE_SECRET_KEY)) throw missing('STRIPE_SECRET_KEY (and STRIPE_WEBHOOK_SECRET)');
  if (!env.STRIPE_WEBHOOK_SECRET) throw missing('STRIPE_WEBHOOK_SECRET');
  return new StripeProvider(new StripeClient({ secretKey: env.STRIPE_SECRET_KEY, apiVersion: env.STRIPE_API_VERSION || undefined }));
}

// ---------------------------------------------------------------------------------------------
// Rows and small helpers

type Row = Record<string, unknown>;
const num = (v: unknown) => Number(v ?? 0);
const str = (v: unknown) => (v === null || v === undefined ? null : String(v));
const now = () => new Date().toISOString();

function parseJson<T>(raw: unknown, fallback: T): T {
  try {
    return JSON.parse(String(raw)) as T;
  } catch {
    return fallback;
  }
}

function toOrder(r: Row): Order {
  return {
    id: String(r.id),
    plugin: String(r.plugin),
    reference: str(r.reference),
    status: String(r.status) as OrderStatus,
    kind: String(r.kind) as OrderKind,
    livemode: num(r.livemode) === 1,
    currency: String(r.currency),
    amountTotal: num(r.amount_total),
    refundedAmount: num(r.refunded_amount),
    items: parseJson<OrderItem[]>(r.items_json, []),
    metadata: parseJson<Record<string, string>>(r.metadata_json, {}),
    userId: str(r.user_id),
    subscriptionStatus: str(r.subscription_status),
    cancelAtPeriodEnd: num(r.cancel_at_period_end) === 1,
    createdAt: String(r.created_at),
    paidAt: str(r.paid_at),
  };
}

function toAdminOrder(r: Row): AdminOrder {
  return {
    ...toOrder(r),
    provider: String(r.provider ?? 'stripe'),
    gateway: str(r.gateway),
    customerEmail: str(r.customer_email),
    providerSessionId: str(r.provider_session_id),
    providerPaymentIntent: str(r.provider_payment_intent),
    providerSubscriptionId: str(r.provider_subscription_id),
  };
}

const forUpdate = (conn: DatabaseConnection) => (conn.sqlite ? '' : ' FOR UPDATE');

/** Locks the order row (by primary key) for the rest of the transaction. All order changes start here. */
async function lockOrder(conn: DatabaseConnection, sql: Sql, id: string | null): Promise<Row | undefined> {
  if (!id || id.length > 64) return undefined;
  const [row] = await sql.all(`SELECT * FROM mayo_payment_orders WHERE id = ?${forUpdate(conn)}`, [id]);
  return row;
}

async function audit(sql: Sql, orderId: string | null, action: string, actor: string, detail: Record<string, unknown> = {}): Promise<void> {
  await sql.run('INSERT INTO mayo_payment_log (id, order_id, action, actor, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)', [
    randomUUID(),
    orderId,
    action,
    actor.slice(0, 120),
    JSON.stringify(detail).slice(0, 2_000),
    now(),
  ]);
}

async function setStatus(sql: Sql, row: Row, next: OrderStatus, extra: Record<string, unknown> = {}): Promise<boolean> {
  const current = String(row.status) as OrderStatus;
  if (!TRANSITIONS[current]?.includes(next)) return false;
  const sets = ['status = ?', 'updated_at = ?'];
  const params: unknown[] = [next, now()];
  for (const [col, val] of Object.entries(extra)) {
    if (!/^[a-z_]+$/.test(col)) throw new Error('bad column');
    sets.push(`${col} = ?`);
    params.push(val);
  }
  params.push(String(row.id));
  await sql.run(`UPDATE mayo_payment_orders SET ${sets.join(', ')} WHERE id = ?`, params);
  return true;
}

// ---------------------------------------------------------------------------------------------
// Outbox: payment hooks are delivered at least once

/** Longest wait between two tries. A hook is never given up: the customer has paid. */
const MAX_WAIT_MS = 3_600_000;

async function enqueueHook(sql: Sql, orderId: string, plugin: string, hook: string, payload: Record<string, unknown>): Promise<void> {
  await sql.run('INSERT INTO mayo_payment_outbox (id, order_id, plugin, hook, payload, attempts, next_attempt_at, created_at) VALUES (?, ?, ?, ?, ?, 0, 0, ?)', [
    randomUUID(),
    orderId,
    plugin,
    hook,
    JSON.stringify(payload),
    // Microsecond-free timestamps can tie inside one transaction; a counter keeps the order.
    `${now()}-${String((sequence = (sequence + 1) % 1_000_000)).padStart(6, '0')}`,
  ]);
}
let sequence = 0;

const DELIVERY_KEY = '__mayo_payment_delivery__';
const g2 = globalThis as unknown as Record<string, Map<string, Promise<unknown>> | undefined>;
const chains: Map<string, Promise<unknown>> = g2[DELIVERY_KEY] ?? (g2[DELIVERY_KEY] = new Map());

/** Delivers one plugin's waiting hooks, oldest first and in order for each order. */
async function deliverFor(conn: DatabaseConnection, plugin: string, at: number): Promise<number> {
  const sql = sqlFor(conn);
  const rows = await sql.all('SELECT * FROM mayo_payment_outbox WHERE delivered_at IS NULL AND plugin = ? ORDER BY created_at, id LIMIT 200', [plugin]);
  /** Orders whose older hook is still waiting: newer ones must not overtake it. */
  const blocked = new Set<string>();
  let delivered = 0;
  for (const row of rows) {
    const orderId = String(row.order_id);
    if (blocked.has(orderId)) continue;
    if (num(row.next_attempt_at) > at) {
      blocked.add(orderId);
      continue;
    }
    const payload = { ...parseJson<Record<string, unknown>>(row.payload, {}), eventId: String(row.id) };
    const result = await pluginEngine.hooks.emitToPlugin(plugin, String(row.hook), payload).catch(() => 'failed' as const);
    // 'unheard': the plugin runs but never asked for this hook, so there is nothing to deliver.
    if (result === 'delivered' || result === 'unheard') {
      await sql.run('UPDATE mayo_payment_outbox SET delivered_at = ? WHERE id = ?', [now(), String(row.id)]);
      delivered += 1;
    } else {
      const attempts = num(row.attempts) + 1;
      const wait = Math.min(10_000 * 2 ** Math.min(attempts, 12), MAX_WAIT_MS);
      await sql.run('UPDATE mayo_payment_outbox SET attempts = ?, next_attempt_at = ? WHERE id = ?', [attempts, at + wait, String(row.id)]);
      blocked.add(orderId);
    }
  }
  return delivered;
}

/**
 * Delivers waiting payment hooks. Each plugin has its own queue, so a slow shop never delays another,
 * and one row is never delivered twice at the same time.
 */
export async function deliverPaymentHooks(conn: DatabaseConnection, at: number = Date.now()): Promise<number> {
  const sql = await ensurePaymentTables(conn);
  const plugins = await sql.all('SELECT DISTINCT plugin FROM mayo_payment_outbox WHERE delivered_at IS NULL');
  const counts = await Promise.all(
    plugins.map((p) => {
      const plugin = String(p.plugin);
      const run = (chains.get(plugin) ?? Promise.resolve()).catch(() => undefined).then(() => deliverFor(conn, plugin, at));
      chains.set(plugin, run.catch(() => undefined));
      return run;
    })
  );
  return counts.reduce((a, b) => a + b, 0);
}

/** A plugin was (re)activated: try its waiting payment hooks right away. */
export async function retryPaymentHooksFor(conn: DatabaseConnection, plugin: string): Promise<void> {
  const sql = await ensurePaymentTables(conn);
  await sql.run('UPDATE mayo_payment_outbox SET next_attempt_at = 0 WHERE delivered_at IS NULL AND plugin = ?', [plugin]);
  await deliverPaymentHooks(conn);
}

/**
 * One round of the retry timer. Runs when the site's own keys are set **or** a plugin gateway is
 * active (scan C6: a site that only takes payments through a plugin gateway still needs its failed
 * payment hooks retried, or a paid order is never delivered). Returns false when there was nothing
 * to do.
 */
export async function paymentDeliveryTick(conn: DatabaseConnection, at: number = Date.now()): Promise<boolean> {
  if (!paymentsStatus().configured && listPaymentGateways().length === 0) return false;
  await applyUnmatchedRefunds(conn);
  if (at - lastReconcileAt >= RECONCILE_INTERVAL_MS) {
    lastReconcileAt = at;
    await reconcilePendingOrders(conn, at).catch(() => undefined);
  }
  await deliverPaymentHooks(conn, at);
  return true;
}

/** A webhook that never arrives (site down, wrong URL, provider outage) is found by asking the provider. */
export const RECONCILE_INTERVAL_MS = 5 * 60_000;
/** An order is only asked about after it had this long to be settled by its webhook. */
export const RECONCILE_MIN_AGE_MS = 10 * 60_000;
const RECONCILE_BATCH = 20;
let lastReconcileAt = 0;

/**
 * Asks Stripe about pending orders older than {@link RECONCILE_MIN_AGE_MS} and settles the ones whose
 * checkout was completed or expired, through the normal event path (so the same checks, audit trail and
 * hooks apply; the synthetic event id makes it run once). Returns how many orders it settled.
 */
export async function reconcilePendingOrders(conn: DatabaseConnection, at: number = Date.now()): Promise<number> {
  const sql = await ensurePaymentTables(conn);
  let provider: PaymentProvider;
  try {
    provider = getPaymentProvider('stripe');
  } catch {
    return 0;
  }
  if (!provider.retrieveSession) return 0;
  const cutoff = new Date(at - RECONCILE_MIN_AGE_MS).toISOString();
  const rows = await sql.all(
    "SELECT id, provider_session_id FROM mayo_payment_orders WHERE status = 'pending' AND provider_session_id IS NOT NULL AND (provider IS NULL OR provider = 'stripe') AND created_at < ? ORDER BY created_at LIMIT " +
      RECONCILE_BATCH,
    [cutoff]
  );
  let settled = 0;
  for (const row of rows) {
    try {
      const session = await provider.retrieveSession(String(row.provider_session_id));
      const type = session.status === 'complete' ? 'checkout.session.completed' : session.status === 'expired' ? 'checkout.session.expired' : null;
      if (!type) continue;
      const result = await handleStripeEvent(conn, {
        id: `evt_recon_${createHash('sha256').update(`${session.id}:${type}`).digest('hex').slice(0, 40)}`,
        type,
        livemode: typeof session.livemode === 'boolean' ? session.livemode : undefined,
        data: { object: { ...session, client_reference_id: session.client_reference_id ?? String(row.id) } },
      } as StripeEvent);
      if (result === 'processed') {
        settled += 1;
        await audit(sql, String(row.id), 'reconciled', 'system', { type });
      }
    } catch {
      // Provider unreachable or the order is gone: try again next round.
    }
  }
  return settled;
}

/** Retries undelivered payment hooks every 30 s. Returns a stop function. */
export function startPaymentDelivery(getConn: () => DatabaseConnection): () => void {
  const timer = setInterval(() => {
    void Promise.resolve()
      .then(() => paymentDeliveryTick(getConn()))
      .catch(() => undefined);
  }, 30_000);
  timer.unref();
  return () => clearInterval(timer);
}

// ---------------------------------------------------------------------------------------------
// Checkout

export const SAME_SITE_PATH = /^\/(?!\/)[A-Za-z0-9\-._~!$&'()*+,;=:@/%?]{0,300}$/;
const MAX_AMOUNT = 99_999_999; // Stripe's limit (8 digits in the smallest unit)

const CheckoutSchema = z
  .object({
    reference: z.string().trim().max(200).optional(),
    /** A plugin gateway "<plugin-slug>/<id>" instead of the site's Stripe/Razorpay keys. */
    gateway: z.string().regex(/^[a-z0-9][a-z0-9-]{0,99}\/[a-z0-9][a-z0-9_-]{0,39}$/, 'gateway must be "<plugin-slug>/<id>".').optional(),
    /** Which built-in gateway takes this payment when several are configured; default is PAYMENTS_PROVIDER. */
    provider: z.enum(['stripe', 'razorpay']).optional(),
    kind: z.enum(['payment', 'subscription']).default('payment'),
    currency: z.string().trim().toLowerCase().regex(/^[a-z]{3}$/),
    items: z
      .array(
        z.object({
          name: z.string().trim().min(1).max(120),
          description: z.string().trim().max(300).optional(),
          amount: z.number().int().min(1).max(MAX_AMOUNT),
          quantity: z.number().int().min(1).max(999).default(1),
        })
      )
      .min(1)
      .max(20),
    recurring: z.object({ interval: z.enum(['day', 'week', 'month', 'year']) }).optional(),
    userId: z.string().max(64).optional(),
    customerEmail: z.string().trim().max(254).email().optional(),
    successPath: z.string().regex(SAME_SITE_PATH, 'successPath must be a path on this site, like /thanks.'),
    cancelPath: z.string().regex(SAME_SITE_PATH, 'cancelPath must be a path on this site, like /cart.'),
    metadata: z.record(z.string().regex(/^[A-Za-z0-9_.-]{1,40}$/), z.string().max(500)).refine((m) => Object.keys(m).length <= 20, 'At most 20 metadata keys.').optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.kind === 'subscription' && !v.recurring) ctx.addIssue({ code: 'custom', message: 'A subscription needs recurring.interval.', path: ['recurring'] });
    if (v.kind === 'payment' && v.recurring) ctx.addIssue({ code: 'custom', message: 'recurring is only for subscriptions.', path: ['recurring'] });
  });

export type CheckoutInput = z.input<typeof CheckoutSchema>;

/** Who made the web request the plugin is handling, as seen by Mayo (never taken from the plugin). */
export interface CheckoutCaller {
  ip?: string;
  userId?: string;
}

const PER_CALLER_PER_MINUTE = 20;
const PER_PLUGIN_PER_MINUTE = 600;
const windows = new Map<string, { start: number; count: number }>();

function takeSlot(key: string, limit: number, at: number): boolean {
  const w = windows.get(key);
  if (!w || at - w.start >= 60_000) {
    if (windows.size > 10_000) windows.clear();
    windows.set(key, { start: at, count: 1 });
    return true;
  }
  if (w.count >= limit) return false;
  w.count += 1;
  return true;
}

/** Tests only. */
export function resetCheckoutLimits(): void {
  windows.clear();
}

/**
 * Starts a Stripe Checkout for a plugin. Validates everything, stores the order (pending), asks the
 * provider for a hosted checkout page and returns its URL. The plugin sends the visitor there.
 */
export async function createCheckout(
  conn: DatabaseConnection,
  plugin: string,
  rawInput: unknown,
  caller: CheckoutCaller = {},
  lookupUserEmail?: (userId: string) => Promise<string | null>
): Promise<{ orderId: string; url: string }> {
  const parsed = CheckoutSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new PaymentError('INVALID_CHECKOUT', `Invalid checkout: ${parsed.error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ')}`, 400);
  }
  const input = parsed.data;
  if (!enabledCurrencies().includes(input.currency)) throw new PaymentError('CURRENCY_NOT_ALLOWED', `Currency "${input.currency}" is not enabled on this site.`, 400);
  const total = input.items.reduce((sum, i) => sum + i.amount * i.quantity, 0);
  if (!Number.isSafeInteger(total) || total < 1 || total > MAX_AMOUNT) throw new PaymentError('INVALID_AMOUNT', 'The order total is outside the allowed range.', 400);
  // One visitor cannot use up the shop's allowance: limit each caller first, then the plugin as a whole.
  const at = Date.now();
  const who = caller.userId ?? caller.ip;
  if ((who && !takeSlot(`${plugin}|${who}`, PER_CALLER_PER_MINUTE, at)) || !takeSlot(plugin, PER_PLUGIN_PER_MINUTE, at)) {
    throw new PaymentError('RATE_LIMITED', 'Too many checkouts started. Try again in a minute.', 429);
  }

  if (input.gateway) return checkoutThroughGateway(conn, plugin, input, total, caller, lookupUserEmail);
  if (input.provider && input.gateway) throw new PaymentError('INVALID_CHECKOUT', 'Use either "provider" or "gateway", not both.', 400);
  if (input.provider && !configuredBuiltinProviders().some((p) => p.name === input.provider)) {
    throw new PaymentError('PROVIDER_NOT_CONFIGURED', `Payment provider "${input.provider}" is not configured on this site.`, 400);
  }
  const provider = getPaymentProvider(input.provider);
  // A plugin may name any user id, so the account email is filled in only for the signed-in visitor
  // themself: otherwise the checkout page would show another person's email address.
  let email = input.customerEmail ?? null;
  if (input.userId && input.userId === caller.userId && lookupUserEmail) email = (await lookupUserEmail(input.userId)) ?? email;

  const sql = await ensurePaymentTables(conn);
  const id = randomUUID();
  const created = now();
  await sql.run(
    'INSERT INTO mayo_payment_orders (id, plugin, reference, status, kind, livemode, currency, amount_total, refunded_amount, items_json, metadata_json, user_id, customer_email, created_at, updated_at, provider) ' +
      "VALUES (?, ?, ?, 'pending', ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?)",
    [id, plugin, input.reference ?? null, input.kind, provider.mode === 'live' ? 1 : 0, input.currency, total, JSON.stringify(input.items), JSON.stringify(input.metadata ?? {}), input.userId ?? null, email, created, created, provider.name]
  );

  const site = getEnvConfig().SITE_URL.replace(/\/+$/, '');
  const mark = (path: string) => `${site}${path}${path.includes('?') ? '&' : '?'}mayo_order=${id}`;
  try {
    const session = await provider.createCheckout({
      orderId: id,
      kind: input.kind,
      currency: input.currency,
      items: input.items as OrderItem[],
      recurringInterval: input.recurring?.interval,
      successUrl: mark(input.successPath),
      cancelUrl: mark(input.cancelPath),
      customerEmail: email ?? undefined,
    });
    await sql.run('UPDATE mayo_payment_orders SET provider_session_id = ?, updated_at = ? WHERE id = ?', [session.sessionId, now(), id]);
    await audit(sql, id, 'checkout_created', `plugin:${plugin}`, { total, currency: input.currency, kind: input.kind });
    return { orderId: id, url: session.url };
  } catch (err) {
    await sql.run("UPDATE mayo_payment_orders SET status = 'failed', updated_at = ? WHERE id = ?", [now(), id]);
    await audit(sql, id, 'checkout_failed', `plugin:${plugin}`, { code: err instanceof PaymentError ? err.code : 'unknown' });
    throw err;
  }
}

type ParsedCheckout = z.output<typeof CheckoutSchema>;

/** What a gateway's checkout handler must return; anything else fails the order. */
const GatewaySessionSchema = z.object({
  url: z.string().max(2048).refine((u) => {
    try {
      return new URL(u).protocol === 'https:';
    } catch {
      return false;
    }
  }, 'url must be an https URL'),
  sessionId: z.string().regex(/^[\x21-\x7e]{1,80}$/),
  livemode: z.boolean().optional(),
});

/**
 * Checkout through a plugin gateway (TASKS R2.1 slice 2). Same rules as the built-in providers: the
 * host fixes the total and stores the order before the gateway is asked; the gateway only creates
 * its hosted page. Its session id is stored as "<gateway>#<id>" so it can never match another
 * gateway's (or Stripe's) session. Nothing is marked paid here.
 */
async function checkoutThroughGateway(
  conn: DatabaseConnection,
  plugin: string,
  input: ParsedCheckout,
  total: number,
  caller: CheckoutCaller,
  lookupUserEmail?: (userId: string) => Promise<string | null>
): Promise<{ orderId: string; url: string }> {
  const key = input.gateway!;
  const gateway = getPaymentGateway(key);
  if (!gateway) throw new PaymentError('UNKNOWN_GATEWAY', `Payment gateway "${key}" is not installed or not active.`, 400);
  if (!gateway.currencies.includes(input.currency)) throw new PaymentError('CURRENCY_NOT_ALLOWED', `Gateway "${key}" does not take "${input.currency}".`, 400);
  if (input.kind === 'subscription') throw new PaymentError('SUBSCRIPTIONS_NOT_SUPPORTED', 'Subscriptions through plugin gateways are not available yet. Use one-time payments.', 400);
  let email = input.customerEmail ?? null;
  if (input.userId && input.userId === caller.userId && lookupUserEmail) email = (await lookupUserEmail(input.userId)) ?? email;

  const sql = await ensurePaymentTables(conn);
  const id = randomUUID();
  const created = now();
  await sql.run(
    'INSERT INTO mayo_payment_orders (id, plugin, reference, status, kind, livemode, currency, amount_total, refunded_amount, items_json, metadata_json, user_id, customer_email, created_at, updated_at, provider, gateway) ' +
      "VALUES (?, ?, ?, 'pending', ?, 0, ?, ?, 0, ?, ?, ?, ?, ?, ?, 'gateway', ?)",
    [id, plugin, input.reference ?? null, input.kind, input.currency, total, JSON.stringify(input.items), JSON.stringify(input.metadata ?? {}), input.userId ?? null, email, created, created, key]
  );
  const site = getEnvConfig().SITE_URL.replace(/\/+$/, '');
  const mark = (path: string) => `${site}${path}${path.includes('?') ? '&' : '?'}mayo_order=${id}`;
  try {
    let raw: unknown;
    try {
      raw = await runPaymentGateway(key, 'checkout', {
        orderId: id,
        kind: input.kind,
        currency: input.currency,
        items: input.items,
        amountTotal: total,
        successUrl: mark(input.successPath),
        cancelUrl: mark(input.cancelPath),
        customerEmail: email ?? undefined,
      });
    } catch {
      throw new PaymentError('PROVIDER_ERROR', `Payment gateway "${key}" failed.`, 502);
    }
    const session = GatewaySessionSchema.safeParse(raw);
    if (!session.success) throw new PaymentError('PROVIDER_ERROR', `Payment gateway "${key}" returned an invalid checkout (needs an https url and a sessionId).`, 502);
    await sql.run('UPDATE mayo_payment_orders SET provider_session_id = ?, livemode = ?, updated_at = ? WHERE id = ?', [`${key}#${session.data.sessionId}`, session.data.livemode ? 1 : 0, now(), id]);
    await audit(sql, id, 'checkout_created', `plugin:${plugin}`, { total, currency: input.currency, kind: input.kind, gateway: key });
    return { orderId: id, url: session.data.url };
  } catch (err) {
    await sql.run("UPDATE mayo_payment_orders SET status = 'failed', updated_at = ? WHERE id = ?", [now(), id]);
    await audit(sql, id, 'checkout_failed', `plugin:${plugin}`, { code: err instanceof PaymentError ? err.code : 'unknown', gateway: key });
    throw err;
  }
}

// ---------------------------------------------------------------------------------------------
// Reading orders

export async function getOrder(conn: DatabaseConnection, id: string, scope: { plugin?: string } = {}): Promise<AdminOrder | null> {
  if (typeof id !== 'string' || id.length > 64) return null;
  const sql = await ensurePaymentTables(conn);
  const [row] = await sql.all('SELECT * FROM mayo_payment_orders WHERE id = ?', [id]);
  if (!row) return null;
  // A plugin sees only its own orders (never another plugin's, even by guessing an id).
  if (scope.plugin && String(row.plugin) !== scope.plugin) return null;
  return toAdminOrder(row);
}

export async function listOrders(
  conn: DatabaseConnection,
  opts: { plugin?: string; status?: string; limit?: number; offset?: number } = {}
): Promise<{ items: AdminOrder[]; total: number }> {
  const sql = await ensurePaymentTables(conn);
  const where: string[] = [];
  const params: unknown[] = [];
  if (opts.plugin) {
    where.push('plugin = ?');
    params.push(opts.plugin);
  }
  if (opts.status) {
    if (!Object.keys(TRANSITIONS).includes(opts.status)) {
      throw new PaymentError('VALIDATION_ERROR', 'Unknown order status filter.', 400);
    }
    where.push('status = ?');
    params.push(opts.status);
  }
  const clause = where.length ? ` WHERE ${where.join(' AND ')}` : '';
  const limit = Math.min(Math.max(Math.trunc(opts.limit ?? 25) || 25, 1), 100);
  const offset = Math.max(Math.trunc(opts.offset ?? 0) || 0, 0);
  const [{ n } = { n: 0 }] = await sql.all(`SELECT COUNT(*) AS n FROM mayo_payment_orders${clause}`, params);
  const rows = await sql.all(`SELECT * FROM mayo_payment_orders${clause} ORDER BY created_at DESC LIMIT ${limit} OFFSET ${offset}`, params);
  return { items: rows.map(toAdminOrder), total: Number(n) };
}

// ---------------------------------------------------------------------------------------------
// Charges: one per payment (one-time) or per paid invoice (subscription)

async function recordCharge(sql: Sql, orderId: string, paymentIntent: string | null, amount: number): Promise<void> {
  if (!paymentIntent || amount < 1) return;
  const [has] = await sql.all('SELECT order_id FROM mayo_payment_charges WHERE payment_intent = ?', [paymentIntent]);
  if (has) return;
  await sql.run('INSERT INTO mayo_payment_charges (payment_intent, order_id, amount, refunded_amount, locked_until, created_at) VALUES (?, ?, ?, 0, 0, ?)', [paymentIntent, orderId, amount, now()]);
}

/** Recomputes the order's refunded total from its charges; returns true when it changed. */
async function applyRefundTotals(conn: DatabaseConnection, sql: Sql, orderId: string): Promise<boolean> {
  const order = await lockOrder(conn, sql, orderId);
  if (!order) return false;
  const charges = await sql.all(`SELECT amount, refunded_amount FROM mayo_payment_charges WHERE order_id = ?${forUpdate(conn)}`, [orderId]);
  const charged = charges.reduce((s, c) => s + num(c.amount), 0);
  const refunded = charges.reduce((s, c) => s + num(c.refunded_amount), 0);
  if (refunded === num(order.refunded_amount) || refunded < 1) return false;
  return setStatus(sql, order, refunded >= charged ? 'refunded' : 'partially_refunded', { refunded_amount: refunded });
}

async function refundPayload(sql: Sql, orderId: string): Promise<Record<string, unknown>> {
  const [o] = await sql.all('SELECT * FROM mayo_payment_orders WHERE id = ?', [orderId]);
  return { orderId, reference: str(o?.reference), refundedAmount: num(o?.refunded_amount), amountTotal: num(o?.amount_total), currency: String(o?.currency) };
}

/** Stores a charge's cumulative refunded amount (never lowers it), updates the order and queues the hook. */
async function applyRefundToCharge(conn: DatabaseConnection, sql: Sql, paymentIntent: string, total: number): Promise<boolean> {
  const [hit] = await sql.all('SELECT order_id FROM mayo_payment_charges WHERE payment_intent = ?', [paymentIntent]);
  if (!hit) return false;
  const orderId = String(hit.order_id);
  const order = await lockOrder(conn, sql, orderId);
  if (!order) return false;
  const [charge] = await sql.all(`SELECT * FROM mayo_payment_charges WHERE payment_intent = ?${forUpdate(conn)}`, [paymentIntent]);
  const refunded = Math.min(total, num(charge?.amount));
  if (refunded <= num(charge?.refunded_amount)) return true; // already known
  await sql.run('UPDATE mayo_payment_charges SET refunded_amount = ? WHERE payment_intent = ?', [refunded, paymentIntent]);
  if (await applyRefundTotals(conn, sql, orderId)) {
    await audit(sql, orderId, 'refunded', String(order.provider ?? 'stripe'), { refunded });
    await enqueueHook(sql, orderId, String(order.plugin), 'payment_refunded', await refundPayload(sql, orderId));
  }
  return true;
}

/**
 * Refund events can arrive before the payment they belong to is recorded (or at the same moment, in
 * another transaction). They are parked and applied here once the charge exists.
 */
export async function applyUnmatchedRefunds(conn: DatabaseConnection): Promise<void> {
  const sql = await ensurePaymentTables(conn);
  const ready = await sql.all('SELECT u.payment_intent AS pi, u.refunded_amount AS amount FROM mayo_payment_unmatched u JOIN mayo_payment_charges c ON c.payment_intent = u.payment_intent');
  for (const row of ready) {
    await inTransaction(conn, async (tx) => {
      if (await applyRefundToCharge(conn, tx, String(row.pi), num(row.amount))) await tx.run('DELETE FROM mayo_payment_unmatched WHERE payment_intent = ?', [String(row.pi)]);
    });
  }
}

/** Refund events still waiting for their payment (shown to the owner on the payments screen). */
export async function listUnmatchedRefunds(conn: DatabaseConnection): Promise<Array<{ paymentIntent: string; refundedAmount: number; createdAt: string }>> {
  const sql = await ensurePaymentTables(conn);
  const rows = await sql.all('SELECT payment_intent, refunded_amount, created_at FROM mayo_payment_unmatched ORDER BY created_at ASC LIMIT 200');
  return rows.map((r) => ({ paymentIntent: String(r.payment_intent), refundedAmount: num(r.refunded_amount), createdAt: String(r.created_at) }));
}

/** The owner decides a parked refund will never match a payment (for example a payment made outside this site). Logged. */
export async function dismissUnmatchedRefund(conn: DatabaseConnection, paymentIntent: string, actor: string): Promise<void> {
  await ensurePaymentTables(conn);
  await inTransaction(conn, async (tx) => {
    const [row] = await tx.all('SELECT refunded_amount FROM mayo_payment_unmatched WHERE payment_intent = ?', [paymentIntent]);
    if (!row) throw new PaymentError('UNMATCHED_NOT_FOUND', 'No such waiting refund.', 404);
    await tx.run('DELETE FROM mayo_payment_unmatched WHERE payment_intent = ?', [paymentIntent]);
    await audit(tx, null, 'unmatched_dismissed', actor, { paymentIntent, refundedAmount: num(row.refunded_amount) });
  });
}

// ---------------------------------------------------------------------------------------------
// Refunds and subscription cancellation

const REFUND_LOCK_MS = 60_000;

/** What a gateway's refund handler must return: the provider's refund id. */
const GatewayRefundSchema = z.object({ id: z.string().regex(/^[\x21-\x7e]{1,80}$/) });

/**
 * Refunds an order made through a plugin gateway with that gateway's `refund` handler (TASKS R2.1
 * slice 4). The handler only gets this order's session id, the amount the host already checked, the
 * currency and an idempotency key (same key on a retry, so a lost answer never refunds twice).
 */
function gatewayRefunder(order: AdminOrder): Pick<PaymentProvider, 'refund'> {
  const key = order.gateway ?? '';
  const gateway = getPaymentGateway(key);
  if (!gateway) throw new PaymentError('UNKNOWN_GATEWAY', `Payment gateway "${key}" is not installed or not active.`, 409);
  if (!gateway.operations.includes('refund')) {
    throw new PaymentError('NOT_SUPPORTED', `Payment gateway "${key}" cannot refund from Mayo. Refund the payment in the provider's dashboard.`, 409);
  }
  return {
    async refund(req) {
      const prefix = `${key}#`;
      if (!req.paymentIntent.startsWith(prefix)) throw new PaymentError('NOT_REFUNDABLE', 'This payment was not taken by the order\'s gateway.', 409);
      let raw: unknown;
      try {
        raw = await runPaymentGateway(key, 'refund', {
          sessionId: req.paymentIntent.slice(prefix.length),
          amount: req.amount,
          currency: order.currency,
          orderId: req.orderId,
          idempotencyKey: req.idempotencyKey,
        });
      } catch {
        throw new PaymentError('PROVIDER_ERROR', `Payment gateway "${key}" could not make the refund.`, 502);
      }
      const parsed = GatewayRefundSchema.safeParse(raw);
      if (!parsed.success) throw new PaymentError('PROVIDER_ERROR', `Payment gateway "${key}" returned an invalid refund (needs an id).`, 502);
      return { id: parsed.data.id };
    },
  };
}

export async function refundOrder(
  conn: DatabaseConnection,
  id: string,
  amount: number | undefined,
  actor: string,
  scope: { plugin?: string } = {}
): Promise<AdminOrder> {
  const order = await getOrder(conn, id, scope);
  if (!order) throw new PaymentError('ORDER_NOT_FOUND', 'Order not found.', 404);
  // A subscription that was refunded can have a newer renewal that is still refundable.
  const refundable = ['paid', 'partially_refunded', 'flagged'].includes(order.status) || (order.kind === 'subscription' && order.status === 'refunded');
  if (!refundable) throw new PaymentError('NOT_REFUNDABLE', 'Only paid orders can be refunded.', 409);
  const builtIn = order.provider === 'gateway' ? null : getPaymentProvider(order.provider as ProviderName);
  const provider = builtIn ?? gatewayRefunder(order);
  if (builtIn && (builtIn.mode === 'live') !== order.livemode) throw new PaymentError('MODE_MISMATCH', 'This order was made in a different (test/live) mode than the current key.', 409);
  await ensurePaymentTables(conn);

  // 1. Reserve: one refund per charge at a time, decided under the order lock.
  const claim = await inTransaction(conn, async (sql) => {
    await lockOrder(conn, sql, order.id);
    const charges = await sql.all(`SELECT * FROM mayo_payment_charges WHERE order_id = ?${forUpdate(conn)}`, [order.id]);
    const charge = charges.filter((c) => num(c.amount) > num(c.refunded_amount)).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))[0];
    if (!charge) throw new PaymentError('NOT_REFUNDABLE', 'There is no payment left to refund on this order.', 409);
    if (num(charge.locked_until) > Date.now()) throw new PaymentError('REFUND_IN_PROGRESS', 'A refund for this order is already being processed.', 409);
    const left = num(charge.amount) - num(charge.refunded_amount);
    const refund = amount ?? left;
    if (!Number.isInteger(refund) || refund < 1 || refund > left) {
      throw new PaymentError('INVALID_AMOUNT', `The refund must be between 1 and ${left} (what is left of the latest payment).`, 400);
    }
    const lockedUntil = Date.now() + REFUND_LOCK_MS;
    await sql.run('UPDATE mayo_payment_charges SET locked_until = ? WHERE payment_intent = ?', [lockedUntil, String(charge.payment_intent)]);
    return { paymentIntent: String(charge.payment_intent), before: num(charge.refunded_amount), refund, lockedUntil };
  });

  // 2. Ask the provider. Same charge + same already-refunded total + same amount = same key, so a
  //    retry after a lost response returns the first refund instead of making a second one.
  const key = `mayo-refund-${createHash('sha256').update(`${order.id}:${claim.paymentIntent}:${claim.before}:${claim.refund}`).digest('hex').slice(0, 40)}`;
  let refundId: string;
  try {
    refundId = (await provider.refund({ paymentIntent: claim.paymentIntent, amount: claim.refund, orderId: order.id, idempotencyKey: key })).id;
  } catch (err) {
    // Only our own reservation is lifted: if it ran out and another refund took the charge, that one stays.
    await sqlFor(conn).run('UPDATE mayo_payment_charges SET locked_until = 0 WHERE payment_intent = ? AND locked_until = ?', [claim.paymentIntent, claim.lockedUntil]);
    throw err;
  }

  // 3. Record it. The refund webhook may already have stored the same or a larger total: keep the larger.
  await inTransaction(conn, async (sql) => {
    await lockOrder(conn, sql, order.id);
    const [charge] = await sql.all(`SELECT * FROM mayo_payment_charges WHERE payment_intent = ?${forUpdate(conn)}`, [claim.paymentIntent]);
    const total = Math.min(num(charge?.amount), Math.max(num(charge?.refunded_amount), claim.before + claim.refund));
    // The total always counts (the money has moved); the reservation is lifted only when it is still ours.
    await sql.run('UPDATE mayo_payment_charges SET refunded_amount = ?, locked_until = CASE WHEN locked_until = ? THEN 0 ELSE locked_until END WHERE payment_intent = ?', [total, claim.lockedUntil, claim.paymentIntent]);
    if (await applyRefundTotals(conn, sql, order.id)) await enqueueHook(sql, order.id, order.plugin, 'payment_refunded', await refundPayload(sql, order.id));
    await audit(sql, order.id, 'refund', actor, { amount: claim.refund, refundId });
  });
  void deliverPaymentHooks(conn).catch(() => undefined);
  return (await getOrder(conn, id))!;
}

export async function cancelOrderSubscription(conn: DatabaseConnection, id: string, actor: string, scope: { plugin?: string } = {}): Promise<AdminOrder> {
  const order = await getOrder(conn, id, scope);
  if (!order) throw new PaymentError('ORDER_NOT_FOUND', 'Order not found.', 404);
  if (order.kind !== 'subscription' || !order.providerSubscriptionId) throw new PaymentError('NOT_A_SUBSCRIPTION', 'This order has no active subscription.', 409);
  const provider = getPaymentProvider(order.provider as ProviderName);
  await provider.cancelSubscription({ subscriptionId: order.providerSubscriptionId, idempotencyKey: `mayo-cancel-${order.id}-${randomUUID()}` });
  const sql = await ensurePaymentTables(conn);
  // Shown at once; Stripe's customer.subscription.updated event confirms it.
  await sql.run('UPDATE mayo_payment_orders SET cancel_at_period_end = 1, updated_at = ? WHERE id = ?', [now(), order.id]);
  await audit(sql, order.id, 'subscription_cancel_requested', actor);
  return { ...order, cancelAtPeriodEnd: true };
}

// ---------------------------------------------------------------------------------------------
// Webhooks

export interface StripeEvent {
  id: string;
  type: string;
  created?: number;
  livemode?: boolean;
  data: { object: Record<string, unknown> };
}

const idOf = (v: unknown): string | null => (typeof v === 'string' ? v : v && typeof v === 'object' && typeof (v as { id?: unknown }).id === 'string' ? (v as { id: string }).id : null);
const orderIdIn = (meta: unknown): string | null => {
  const v = (meta as { order_id?: unknown } | undefined)?.order_id;
  return typeof v === 'string' && v.length <= 64 ? v : null;
};

/** Subscription id and order metadata of an invoice, in both API shapes (older and `parent.subscription_details`). */
function invoiceRefs(inv: Record<string, unknown>): { subscription: string | null; orderId: string | null } {
  const older = inv.subscription_details as { metadata?: unknown } | undefined;
  const newer = (inv.parent as { subscription_details?: { subscription?: unknown; metadata?: unknown } } | undefined)?.subscription_details;
  return { subscription: idOf(inv.subscription) ?? idOf(newer?.subscription), orderId: orderIdIn(newer?.metadata) ?? orderIdIn(older?.metadata) };
}

/** Locks the order a subscription event belongs to: by stored subscription id, else by the order id in metadata. */
async function lockBySubscription(conn: DatabaseConnection, sql: Sql, subscription: string | null, orderId: string | null): Promise<Row | undefined> {
  if (subscription) {
    const [hit] = await sql.all('SELECT id FROM mayo_payment_orders WHERE provider_subscription_id = ?', [subscription]);
    if (hit) return lockOrder(conn, sql, String(hit.id));
  }
  return lockOrder(conn, sql, orderId);
}

/** A verified "this was paid": fulfils the order, or flags it when the money differs from what was asked. */
async function settleOrder(sql: Sql, row: Row, actor: string, eventId: string, matches: boolean, paid: unknown, extra: Record<string, unknown> = {}): Promise<void> {
  if (!matches) {
    // Never fulfil an order whose paid amount differs from what the server asked for.
    if (await setStatus(sql, row, 'flagged')) await audit(sql, String(row.id), 'amount_mismatch', actor, { event: eventId, paid, expected: num(row.amount_total) });
    return;
  }
  if (!(await setStatus(sql, row, 'paid', { paid_at: now(), ...extra }))) return;
  await audit(sql, String(row.id), 'paid', actor, { event: eventId });
  await enqueueHook(sql, String(row.id), String(row.plugin), 'payment_succeeded', {
    orderId: String(row.id),
    reference: str(row.reference),
    kind: String(row.kind),
    currency: String(row.currency),
    amountTotal: num(row.amount_total),
    userId: str(row.user_id),
    metadata: parseJson(row.metadata_json, {}),
  });
}

async function failOrder(sql: Sql, row: Row, actor: string, eventId: string, expired: boolean): Promise<void> {
  if (!(await setStatus(sql, row, expired ? 'expired' : 'failed'))) return;
  await audit(sql, String(row.id), expired ? 'expired' : 'payment_failed', actor, { event: eventId });
  await enqueueHook(sql, String(row.id), String(row.plugin), 'payment_failed', { orderId: String(row.id), reference: str(row.reference), reason: expired ? 'expired' : 'failed', userId: str(row.user_id) });
}

/** Records a charge's refunded total, or keeps it until the payment it belongs to is recorded. */
async function refundOrPark(conn: DatabaseConnection, sql: Sql, payment: string, total: number): Promise<void> {
  if (await applyRefundToCharge(conn, sql, payment, total)) return;
  const [parked] = await sql.all('SELECT refunded_amount FROM mayo_payment_unmatched WHERE payment_intent = ?', [payment]);
  if (!parked) await sql.run('INSERT INTO mayo_payment_unmatched (payment_intent, refunded_amount, created_at) VALUES (?, ?, ?)', [payment, total, now()]);
  else if (total > num(parked.refunded_amount)) await sql.run('UPDATE mayo_payment_unmatched SET refunded_amount = ? WHERE payment_intent = ?', [total, payment]);
}

interface Prepared {
  /** Looked up at Stripe before the transaction (network calls never run inside it). */
  invoicePaymentIntent?: string | null;
}

/** An order made through Stripe: a Stripe event never settles an order of another provider. */
function isStripeOrder(row: Record<string, unknown>): boolean {
  return !['razorpay', 'gateway'].includes(String(row.provider ?? 'stripe'));
}

async function applyEvent(conn: DatabaseConnection, sql: Sql, event: StripeEvent, prepared: Prepared): Promise<boolean> {
  const obj = event.data?.object ?? {};
  const providerLive = getPaymentProvider('stripe').mode === 'live';
  // Test events never touch live orders and the other way round.
  if (typeof event.livemode === 'boolean' && event.livemode !== providerLive) {
    await audit(sql, null, 'event_mode_mismatch', 'stripe', { event: event.id, type: event.type });
    return false;
  }

  switch (event.type) {
    case 'checkout.session.completed':
    case 'checkout.session.async_payment_succeeded': {
      const session = obj as unknown as StripeCheckoutSession;
      const row = await lockOrder(conn, sql, session.client_reference_id ?? null);
      // (A missing stored session id means saving it failed after Stripe had created the session.)
      if (!row || !isStripeOrder(row) || (row.provider_session_id && String(row.provider_session_id) !== session.id)) {
        await audit(sql, null, 'event_unknown_order', 'stripe', { event: event.id, session: session.id });
        return false;
      }
      const intent = idOf(session.payment_intent);
      await sql.run(
        'UPDATE mayo_payment_orders SET provider_session_id = COALESCE(provider_session_id, ?), provider_payment_intent = COALESCE(?, provider_payment_intent), provider_subscription_id = COALESCE(?, provider_subscription_id), provider_customer_id = COALESCE(?, provider_customer_id) WHERE id = ?',
        [session.id, intent, idOf(session.subscription), idOf(session.customer), String(row.id)]
      );
      if (session.payment_status !== 'paid') return true; // not paid yet: wait for async_payment_succeeded
      if (session.mode === 'payment') await recordCharge(sql, String(row.id), intent, num(session.amount_total));
      const matches = num(session.amount_total) === num(row.amount_total) && String(session.currency ?? '').toLowerCase() === String(row.currency) && session.mode === String(row.kind);
      const subscriptionStatus: Record<string, unknown> = session.mode === 'subscription' ? { subscription_status: str(row.subscription_status) ?? 'active' } : {};
      await settleOrder(sql, row, 'stripe', event.id, matches, session.amount_total, subscriptionStatus);
      return true;
    }

    case 'checkout.session.async_payment_failed':
    case 'checkout.session.expired': {
      const session = obj as unknown as StripeCheckoutSession;
      const row = await lockOrder(conn, sql, session.client_reference_id ?? null);
      if (!row || !isStripeOrder(row) || String(row.provider_session_id) !== session.id) return false;
      await failOrder(sql, row, 'stripe', event.id, event.type === 'checkout.session.expired');
      return true;
    }

    case 'charge.refunded': {
      const intent = idOf(obj.payment_intent);
      const total = num(obj.amount_refunded);
      if (!intent || total < 1) return false;
      // Wait for a checkout event of the same order that is being processed right now.
      await lockOrder(conn, sql, orderIdIn(obj.metadata));
      await refundOrPark(conn, sql, intent, total);
      return true;
    }

    case 'customer.subscription.updated':
    case 'customer.subscription.deleted': {
      const row = await lockBySubscription(conn, sql, idOf(obj.id), orderIdIn(obj.metadata));
      if (!row) return false;
      const deleted = event.type === 'customer.subscription.deleted';
      const status = deleted ? 'canceled' : String(obj.status ?? '');
      if (!/^[a-z_]{1,32}$/.test(status)) return false;
      const created = num(event.created);
      // Flexible billing can set only the date (cancel_at), without the flag. It counts when it falls in the current period.
      const periodEnd = num((obj.items as { data?: Array<{ current_period_end?: unknown }> } | undefined)?.data?.[0]?.current_period_end ?? obj.current_period_end);
      const ending = !deleted && (obj.cancel_at_period_end === true || (typeof obj.cancel_at === 'number' && obj.cancel_at <= periodEnd));
      // Stripe does not promise order: cancelled is final, and an older update never replaces a newer one.
      if (String(row.subscription_status) === 'canceled' || (created && created < num(row.subscription_event_at))) return true;
      await sql.run(
        'UPDATE mayo_payment_orders SET subscription_status = ?, cancel_at_period_end = ?, subscription_event_at = ?, provider_subscription_id = COALESCE(provider_subscription_id, ?), updated_at = ? WHERE id = ?',
        [status, ending ? 1 : 0, created || null, idOf(obj.id), now(), String(row.id)]
      );
      await enqueueHook(sql, String(row.id), String(row.plugin), deleted ? 'subscription_canceled' : 'subscription_updated', {
        orderId: String(row.id),
        reference: str(row.reference),
        userId: str(row.user_id),
        status,
        cancelAtPeriodEnd: ending,
      });
      return true;
    }

    case 'invoice.paid':
    case 'invoice.payment_failed': {
      const refs = invoiceRefs(obj);
      const row = await lockBySubscription(conn, sql, refs.subscription, refs.orderId);
      if (!row || String(row.kind) !== 'subscription') return false;
      const payload = { orderId: String(row.id), reference: str(row.reference), userId: str(row.user_id) };
      if (event.type === 'invoice.payment_failed') {
        await enqueueHook(sql, String(row.id), String(row.plugin), 'subscription_payment_failed', payload);
        return true;
      }
      await sql.run('UPDATE mayo_payment_orders SET provider_subscription_id = COALESCE(provider_subscription_id, ?) WHERE id = ?', [refs.subscription, String(row.id)]);
      await recordCharge(sql, String(row.id), prepared.invoicePaymentIntent ?? null, num(obj.amount_paid));
      // The first invoice is the checkout itself (payment_succeeded); only renewals are announced here.
      if (obj.billing_reason === 'subscription_cycle') {
        await enqueueHook(sql, String(row.id), String(row.plugin), 'subscription_renewed', { ...payload, amount: num(obj.amount_paid), currency: String(obj.currency ?? row.currency) });
      }
      return true;
    }

    default:
      return false; // events Mayo does not use are acknowledged and ignored
  }
}

export type WebhookResult = 'processed' | 'duplicate' | 'ignored';

async function seen(sql: Sql, id: string): Promise<boolean> {
  return (await sql.all('SELECT id FROM mayo_payment_events WHERE id = ?', [id])).length > 0;
}

/**
 * Handles one VERIFIED Stripe event once. The event id is written in the same transaction as the
 * changes and the hooks to deliver: if anything fails nothing is stored and the error is returned to
 * Stripe, which retries. A redelivery, or a parallel copy, hits the stored id and changes nothing.
 */
export async function handleStripeEvent(conn: DatabaseConnection, event: StripeEvent): Promise<WebhookResult> {
  if (!event || typeof event.id !== 'string' || !/^evt_[A-Za-z0-9_]{4,120}$/.test(event.id) || typeof event.type !== 'string' || event.type.length > 100) {
    throw new PaymentError('INVALID_EVENT', 'Malformed event.', 400);
  }
  const sql = await ensurePaymentTables(conn);
  if (await seen(sql, event.id)) return 'duplicate';

  const prepared: Prepared = {};
  if (event.type === 'invoice.paid') {
    const obj = event.data?.object ?? {};
    const payments = obj.payments as { data?: Array<{ payment?: { payment_intent?: unknown } }> } | undefined;
    prepared.invoicePaymentIntent = idOf(obj.payment_intent) ?? idOf(payments?.data?.[0]?.payment?.payment_intent);
    const invoiceId = idOf(obj.id);
    if (!prepared.invoicePaymentIntent && invoiceId && num(obj.amount_paid) > 0 && invoiceRefs(obj).subscription) {
      prepared.invoicePaymentIntent = await getPaymentProvider('stripe').invoicePaymentIntent(invoiceId);
    }
  }

  let handled: boolean;
  try {
    handled = await inTransaction(conn, async (tx) => {
      await tx.run('INSERT INTO mayo_payment_events (id, type, received_at) VALUES (?, ?, ?)', [event.id, event.type, now()]);
      return applyEvent(conn, tx, event, prepared);
    });
  } catch (err) {
    // Lost a race with a parallel copy of this event that committed: that is fine. Anything else must
    // reach Stripe as a failure so it retries.
    if (await seen(sql, event.id)) return 'duplicate';
    throw err;
  }
  // A refund that was waiting for this payment, then the hooks (in order).
  await applyUnmatchedRefunds(conn).catch(() => undefined);
  void deliverPaymentHooks(conn).catch(() => undefined);
  return handled ? 'processed' : 'ignored';
}

// ---------------------------------------------------------------------------------------------
// Razorpay webhooks

export interface RazorpayEvent {
  event: string;
  payload?: Record<string, { entity?: Record<string, unknown> } | undefined>;
}

async function applyRazorpayEvent(conn: DatabaseConnection, sql: Sql, id: string, event: RazorpayEvent): Promise<boolean> {
  const link = event.payload?.payment_link?.entity ?? {};
  const payment = event.payload?.payment?.entity ?? {};

  if (event.event === 'refund.processed') {
    const paymentId = idOf(event.payload?.refund?.entity?.payment_id);
    // The payment carries the running total of everything refunded on it.
    const total = num(payment.amount_refunded);
    if (!paymentId || total < 1) return false;
    await refundOrPark(conn, sql, paymentId, total);
    return true;
  }
  if (!['payment_link.paid', 'payment_link.expired', 'payment_link.cancelled'].includes(event.event)) return false;

  const row = await lockOrder(conn, sql, typeof link.reference_id === 'string' ? link.reference_id : null);
  // Only the link Mayo created for this order, on a Razorpay order, counts.
  if (!row || String(row.provider) !== 'razorpay' || (row.provider_session_id && String(row.provider_session_id) !== link.id)) {
    await audit(sql, null, 'event_unknown_order', 'razorpay', { event: id });
    return false;
  }
  if (event.event !== 'payment_link.paid') {
    await failOrder(sql, row, 'razorpay', id, event.event === 'payment_link.expired');
    return true;
  }
  const paymentId = idOf(payment.id);
  await sql.run('UPDATE mayo_payment_orders SET provider_payment_intent = COALESCE(?, provider_payment_intent) WHERE id = ?', [paymentId, String(row.id)]);
  await recordCharge(sql, String(row.id), paymentId, num(payment.amount));
  const matches =
    Boolean(paymentId) &&
    num(payment.amount) === num(row.amount_total) &&
    num(link.amount_paid) === num(row.amount_total) &&
    String(link.currency ?? '').toLowerCase() === String(row.currency);
  await settleOrder(sql, row, 'razorpay', id, matches, link.amount_paid);
  return true;
}

/** Handles one VERIFIED Razorpay event once (`x-razorpay-event-id`), with the same guarantees as Stripe's. */
export async function handleRazorpayEvent(conn: DatabaseConnection, eventId: string, event: RazorpayEvent): Promise<WebhookResult> {
  if (!/^[A-Za-z0-9_-]{4,120}$/.test(eventId) || !event || typeof event.event !== 'string' || event.event.length > 100) {
    throw new PaymentError('INVALID_EVENT', 'Malformed event.', 400);
  }
  const id = `rzp_${eventId}`;
  const sql = await ensurePaymentTables(conn);
  if (await seen(sql, id)) return 'duplicate';
  let handled: boolean;
  try {
    handled = await inTransaction(conn, async (tx) => {
      await tx.run('INSERT INTO mayo_payment_events (id, type, received_at) VALUES (?, ?, ?)', [id, event.event, now()]);
      return applyRazorpayEvent(conn, tx, id, event);
    });
  } catch (err) {
    if (await seen(sql, id)) return 'duplicate';
    throw err;
  }
  await applyUnmatchedRefunds(conn).catch(() => undefined);
  void deliverPaymentHooks(conn).catch(() => undefined);
  return handled ? 'processed' : 'ignored';
}

// ---------------------------------------------------------------------------------------------
// Plugin gateway webhooks (TASKS R2.1 slice 3)

/** Request headers a gateway's webhook handler sees. Never cookies or proxy/session headers. */
const GATEWAY_HEADER = /^(content-type|user-agent|webhook-[a-z0-9-]+|x-[a-z0-9-]+|[a-z0-9-]*signature[a-z0-9-]*|paypal-[a-z0-9-]+|stripe-[a-z0-9-]+)$/;
const GATEWAY_HEADER_DENY = /^(x-forwarded-|x-real-ip$|x-csrf|x-xsrf|x-mayo-)/;

/** Keeps the headers a provider signs with; drops the rest. */
export function gatewayWebhookHeaders(raw: Record<string, string | string[] | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(raw)) {
    const key = name.toLowerCase();
    if (!GATEWAY_HEADER.test(key) || GATEWAY_HEADER_DENY.test(key) || value === undefined) continue;
    const text = Array.isArray(value) ? value.join(', ') : value;
    if (text.length > 4_096) continue;
    out[key] = text;
    if (Object.keys(out).length >= 30) break;
  }
  return out;
}

/** What a gateway's webhook handler must return after it checked the provider's signature. */
const GatewayEventsSchema = z.object({
  events: z
    .array(
      z.object({
        /** The provider's event id: a redelivery with the same id changes nothing. */
        id: z.string().regex(/^[\x21-\x7e]{1,80}$/),
        type: z.enum(['paid', 'failed', 'expired']),
        /** The `sessionId` the gateway returned from checkout. */
        sessionId: z.string().regex(/^[\x21-\x7e]{1,80}$/),
        /** Smallest currency unit; must equal the order total for `paid`. */
        amount: z.number().int().nonnegative().optional(),
        currency: z.string().regex(/^[a-z]{3}$/).optional(),
      })
    )
    .max(20),
});

async function applyGatewayEvent(conn: DatabaseConnection, sql: Sql, key: string, eventId: string, event: z.infer<typeof GatewayEventsSchema>['events'][number]): Promise<boolean> {
  // Only an order made through THIS gateway, with the session it returned, can be touched.
  const [hit] = await sql.all("SELECT id FROM mayo_payment_orders WHERE provider_session_id = ? AND provider = 'gateway' AND gateway = ?", [`${key}#${event.sessionId}`, key]);
  const row = hit ? await lockOrder(conn, sql, String(hit.id)) : undefined;
  const actor = `gateway:${key}`;
  if (!row) {
    await audit(sql, null, 'event_unknown_order', actor, { event: eventId });
    return false;
  }
  if (event.type !== 'paid') {
    await failOrder(sql, row, actor, eventId, event.type === 'expired');
    return true;
  }
  // The currency must be named and equal: an amount alone could be a different currency.
  const matches = event.amount === num(row.amount_total) && event.currency === String(row.currency);
  if (matches) await recordCharge(sql, String(row.id), `${key}#${event.sessionId}`, event.amount!);
  await settleOrder(sql, row, actor, eventId, matches, event.amount ?? null);
  return true;
}

/**
 * A webhook call for plugin gateway `key` ("<plugin>/<id>"). The gateway's own `webhook` handler gets
 * the raw body and the allowlisted headers, checks the provider's signature with its own secret and
 * returns the verified events. Each event is applied once (same guarantees as Stripe's).
 */
export async function handleGatewayWebhook(
  conn: DatabaseConnection,
  key: string,
  input: { rawBody: Buffer; headers: Record<string, string | string[] | undefined> }
): Promise<{ processed: number; duplicate: number; ignored: number }> {
  const gateway = getPaymentGateway(key);
  if (!gateway || !gateway.operations.includes('webhook')) throw new PaymentError('UNKNOWN_GATEWAY', 'No such payment gateway webhook.', 404);
  let raw: unknown;
  try {
    raw = await runPaymentGateway(key, 'webhook', { rawBody: input.rawBody.toString('utf8'), headers: gatewayWebhookHeaders(input.headers) });
  } catch {
    // The handler throws when the signature is wrong: one generic answer, the provider retries.
    throw new PaymentError('INVALID_SIGNATURE', 'The gateway refused this webhook.', 400);
  }
  const parsed = GatewayEventsSchema.safeParse(raw ?? { events: [] });
  if (!parsed.success) throw new PaymentError('PROVIDER_ERROR', `Payment gateway "${key}" returned invalid webhook events.`, 502);
  const sql = await ensurePaymentTables(conn);
  const counts = { processed: 0, duplicate: 0, ignored: 0 };
  for (const event of parsed.data.events) {
    const id = `gw_${key}#${event.id}`;
    if (await seen(sql, id)) {
      counts.duplicate++;
      continue;
    }
    try {
      const handled = await inTransaction(conn, async (tx) => {
        await tx.run('INSERT INTO mayo_payment_events (id, type, received_at) VALUES (?, ?, ?)', [id, `gateway.${event.type}`, now()]);
        return applyGatewayEvent(conn, tx, key, id, event);
      });
      counts[handled ? 'processed' : 'ignored']++;
    } catch (err) {
      if (await seen(sql, id)) {
        counts.duplicate++;
        continue;
      }
      throw err;
    }
  }
  void deliverPaymentHooks(conn).catch(() => undefined);
  return counts;
}

// ---------------------------------------------------------------------------------------------
// Permission

const permissionReady = new WeakSet<DatabaseConnection>();

/** Creates the `payments:manage` permission (admins get it; super-admins always pass) on first use. */
export async function ensurePaymentPermission(conn: DatabaseConnection): Promise<void> {
  if (permissionReady.has(conn)) return;
  const sql = sqlFor(conn);
  const has = async (text: string, params: unknown[]) => (await sql.all(text, params)).length > 0;
  // Each row on its own, tolerating a parallel first request that inserted it just now.
  const addIfMissing = async (check: string, checkParams: unknown[], insert: string, params: unknown[]) => {
    if (await has(check, checkParams)) return;
    try {
      await sql.run(insert, params);
    } catch (err) {
      if (!(await has(check, checkParams))) throw err;
    }
  };
  await addIfMissing('SELECT 1 AS x FROM permissions WHERE id = ?', ['payments:manage'], 'INSERT INTO permissions (id, description) VALUES (?, ?)', ['payments:manage', 'View orders and refund payments']);
  if (await has('SELECT 1 AS x FROM roles WHERE id = ?', ['admin'])) {
    await addIfMissing(
      'SELECT 1 AS x FROM role_permissions WHERE role_id = ? AND permission_id = ?',
      ['admin', 'payments:manage'],
      'INSERT INTO role_permissions (role_id, permission_id) VALUES (?, ?)',
      ['admin', 'payments:manage']
    );
  }
  permissionReady.add(conn);
}
