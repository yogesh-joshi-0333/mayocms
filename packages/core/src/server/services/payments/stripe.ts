/**
 * @module services/payments/stripe.ts
 * @description Minimal Stripe client (REST over fetch, no SDK) and webhook signature verification.
 *
 * Why no SDK: the code that handles money stays small enough to read in one sitting, and there is no
 * extra supply-chain surface. Only the calls Mayo needs are implemented: Checkout Sessions, refunds,
 * subscription cancellation and retrieval.
 *
 * Security rules implemented here:
 * - The secret key comes from the environment only and is never logged or returned.
 * - Every request has a timeout, and writes carry an idempotency key so a retry cannot charge twice.
 * - Webhook signatures are verified on the raw body with HMAC-SHA256 and a constant-time compare,
 *   with a 5 minute timestamp tolerance (replay protection); several `v1` signatures are accepted
 *   (Stripe sends two while a signing secret is being rotated).
 */

import { createHmac, timingSafeEqual } from 'node:crypto';

export const STRIPE_API_BASE = 'https://api.stripe.com';
export const WEBHOOK_TOLERANCE_SECONDS = 300;
const REQUEST_TIMEOUT_MS = 15_000;

export class StripeError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: string
  ) {
    super(message);
    this.name = 'StripeError';
  }
}

/** `sk_test_…` is test mode, `sk_live_…` (or restricted `rk_live_…`) is live mode. */
export function keyMode(secretKey: string): 'test' | 'live' | null {
  if (/^(sk|rk)_test_[A-Za-z0-9]+$/.test(secretKey)) return 'test';
  if (/^(sk|rk)_live_[A-Za-z0-9]+$/.test(secretKey)) return 'live';
  return null;
}

export interface StripeClientOptions {
  secretKey: string;
  apiVersion?: string;
  fetchFn?: typeof fetch;
  baseUrl?: string;
}

/** Flattens nested objects/arrays into Stripe's form encoding: `a[b][0][c]=1`. */
export function encodeForm(data: Record<string, unknown>): string {
  const parts: string[] = [];
  const walk = (prefix: string, value: unknown): void => {
    if (value === undefined || value === null) return;
    if (Array.isArray(value)) {
      value.forEach((v, i) => walk(`${prefix}[${i}]`, v));
    } else if (typeof value === 'object') {
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) walk(`${prefix}[${k}]`, v);
    } else {
      parts.push(`${encodeURIComponent(prefix)}=${encodeURIComponent(String(value))}`);
    }
  };
  for (const [k, v] of Object.entries(data)) walk(k, v);
  return parts.join('&');
}

export class StripeClient {
  private readonly fetchFn: typeof fetch;
  private readonly base: string;

  constructor(private readonly options: StripeClientOptions) {
    if (!keyMode(options.secretKey)) throw new StripeError('The Stripe secret key is not valid (expected sk_test_… or sk_live_…).', 0, 'invalid_key');
    this.fetchFn = options.fetchFn ?? fetch;
    this.base = options.baseUrl ?? STRIPE_API_BASE;
  }

  get mode(): 'test' | 'live' {
    return keyMode(this.options.secretKey)!;
  }

  /**
   * One API call. `idempotencyKey` is required for writes: a retry after a network error with the same
   * key returns the first result instead of creating a second object.
   */
  async request<T>(method: 'GET' | 'POST' | 'DELETE', path: string, body?: Record<string, unknown>, idempotencyKey?: string): Promise<T> {
    if (!/^\/v1\/[a-z0-9_/{}.:-]+$/i.test(path)) throw new StripeError('Invalid Stripe path.', 0, 'invalid_path');
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.options.secretKey}`,
      'User-Agent': 'Mayo-Payments/1.0',
    };
    if (this.options.apiVersion) headers['Stripe-Version'] = this.options.apiVersion;
    if (method !== 'GET') {
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
      if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
    }
    let res: Response;
    try {
      const query = method === 'GET' && body ? `?${encodeForm(body)}` : '';
      res = await this.fetchFn(`${this.base}${path}${query}`, {
        method,
        headers,
        body: method === 'GET' || !body ? undefined : encodeForm(body),
        redirect: 'error',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      // Never include the request (it carries customer data) or any header in the error.
      throw new StripeError('Could not reach Stripe. Try again.', 0, 'network_error');
    }
    let json: { error?: { message?: string; code?: string; type?: string } } & Record<string, unknown>;
    try {
      json = (await res.json()) as typeof json;
    } catch {
      throw new StripeError(`Stripe returned an unreadable response (HTTP ${res.status}).`, res.status, 'bad_response');
    }
    if (!res.ok) {
      throw new StripeError(json.error?.message ?? `Stripe error (HTTP ${res.status}).`, res.status, json.error?.code ?? json.error?.type);
    }
    return json as T;
  }

  createCheckoutSession(params: Record<string, unknown>, idempotencyKey: string) {
    return this.request<StripeCheckoutSession>('POST', '/v1/checkout/sessions', params, idempotencyKey);
  }

  async retrieveCheckoutSession(id: string) {
    if (!/^cs_[A-Za-z0-9_]+$/.test(id)) throw new StripeError('Invalid checkout session id.', 0, 'invalid_id');
    return this.request<StripeCheckoutSession>('GET', `/v1/checkout/sessions/${id}`);
  }

  /** The PaymentIntent that paid an invoice. Older API versions put it on the invoice; newer ones list invoice payments. */
  async invoicePaymentIntent(invoiceId: string): Promise<string | null> {
    if (!/^in_[A-Za-z0-9_]+$/.test(invoiceId)) throw new StripeError('Invalid invoice id.', 0, 'invalid_id');
    const invoice = await this.request<{ payment_intent?: unknown }>('GET', `/v1/invoices/${invoiceId}`);
    if (typeof invoice.payment_intent === 'string') return invoice.payment_intent;
    const list = await this.request<{ data?: Array<{ payment?: { payment_intent?: unknown } }> }>('GET', '/v1/invoice_payments', { invoice: invoiceId });
    const intent = list.data?.[0]?.payment?.payment_intent;
    return typeof intent === 'string' ? intent : null;
  }

  createRefund(params: { payment_intent: string; amount?: number; reason?: string; metadata?: Record<string, string> }, idempotencyKey: string) {
    return this.request<{ id: string; status: string; amount: number; currency: string }>('POST', '/v1/refunds', params, idempotencyKey);
  }

  async cancelSubscription(subscriptionId: string, idempotencyKey: string) {
    if (!/^sub_[A-Za-z0-9_]+$/.test(subscriptionId)) throw new StripeError('Invalid subscription id.', 0, 'invalid_id');
    // Cancel at the end of the paid period: the customer keeps what they paid for.
    return this.request<{ id: string; status: string; cancel_at_period_end: boolean }>(
      'POST',
      `/v1/subscriptions/${subscriptionId}`,
      { cancel_at_period_end: true },
      idempotencyKey
    );
  }
}

export interface StripeCheckoutSession {
  id: string;
  url?: string | null;
  mode?: string;
  status?: string;
  payment_status?: string;
  amount_total?: number | null;
  currency?: string | null;
  client_reference_id?: string | null;
  payment_intent?: string | { id: string } | null;
  subscription?: string | { id: string } | null;
  customer?: string | { id: string } | null;
  livemode?: boolean;
  expires_at?: number;
  metadata?: Record<string, string>;
}

// ---------------------------------------------------------------------------------------------
// Webhook signatures

export class WebhookSignatureError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WebhookSignatureError';
  }
}

/**
 * Verifies the `Stripe-Signature` header of a webhook against the RAW request body.
 * Header format: `t=<unix seconds>,v1=<hex>[,v1=<hex>…]`; the signed text is `<t>.<raw body>`.
 * Throws WebhookSignatureError unless a signature matches and the timestamp is recent.
 */
export function verifyStripeSignature(
  rawBody: Buffer | string,
  header: string | undefined,
  secret: string,
  options: { toleranceSeconds?: number; nowSeconds?: number } = {}
): void {
  if (!secret) throw new WebhookSignatureError('Webhook signing secret is not configured.');
  if (!header || header.length > 1_000) throw new WebhookSignatureError('Missing or oversized signature header.');
  let timestamp = 0;
  const signatures: string[] = [];
  for (const part of header.split(',')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const key = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (key === 't' && /^\d{1,12}$/.test(value)) timestamp = Number(value);
    else if (key === 'v1' && /^[a-f0-9]{64}$/i.test(value)) signatures.push(value.toLowerCase());
  }
  if (!timestamp || signatures.length === 0) throw new WebhookSignatureError('Malformed signature header.');

  const body = typeof rawBody === 'string' ? Buffer.from(rawBody, 'utf8') : rawBody;
  const expected = createHmac('sha256', secret).update(`${timestamp}.`).update(body).digest();
  // Compare every candidate in constant time; do not stop early.
  let matched = false;
  for (const sig of signatures) {
    const candidate = Buffer.from(sig, 'hex');
    if (candidate.length === expected.length && timingSafeEqual(candidate, expected)) matched = true;
  }
  if (!matched) throw new WebhookSignatureError('Signature does not match.');

  const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  const tolerance = options.toleranceSeconds ?? WEBHOOK_TOLERANCE_SECONDS;
  if (Math.abs(now - timestamp) > tolerance) throw new WebhookSignatureError('Timestamp is outside the allowed window (possible replay).');
}

/** Builds a valid header for tests and local tooling. */
export function signStripePayload(rawBody: string, secret: string, timestampSeconds: number): string {
  const sig = createHmac('sha256', secret).update(`${timestampSeconds}.${rawBody}`).digest('hex');
  return `t=${timestampSeconds},v1=${sig}`;
}
