/**
 * @module services/payments/razorpay.ts
 * @description Minimal Razorpay client (REST over fetch, no SDK) using Razorpay's hosted Payment Links, and
 * webhook signature verification. Card and UPI details are typed on Razorpay's page only.
 *
 * Same rules as the Stripe client: keys come from the environment and are never logged, every request has a
 * timeout, refunds carry an idempotency key, and webhooks are verified on the raw body in constant time.
 */

import { createHmac, timingSafeEqual } from 'node:crypto';

export const RAZORPAY_API_BASE = 'https://api.razorpay.com';
const REQUEST_TIMEOUT_MS = 15_000;

export class RazorpayError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: string
  ) {
    super(message);
    this.name = 'RazorpayError';
  }
}

/** `rzp_test_…` is test mode, `rzp_live_…` is live mode. */
export function razorpayKeyMode(keyId: string): 'test' | 'live' | null {
  if (/^rzp_test_[A-Za-z0-9]+$/.test(keyId)) return 'test';
  if (/^rzp_live_[A-Za-z0-9]+$/.test(keyId)) return 'live';
  return null;
}

/** Only ever send a customer to Razorpay's own hosts. */
export function isRazorpayCheckoutHost(hostname: string): boolean {
  return hostname === 'rzp.io' || hostname === 'razorpay.com' || hostname.endsWith('.razorpay.com');
}

export interface RazorpayPaymentLink {
  id: string;
  short_url?: string;
  status?: string;
}

export class RazorpayClient {
  readonly mode: 'test' | 'live';

  constructor(private readonly options: { keyId: string; keySecret: string; fetchFn?: typeof fetch; baseUrl?: string }) {
    const mode = razorpayKeyMode(options.keyId);
    if (!mode || !options.keySecret) throw new RazorpayError('The Razorpay keys are not valid (expected rzp_test_… or rzp_live_… and its secret).', 0, 'invalid_key');
    this.mode = mode;
  }

  private async request<T>(path: string, body: Record<string, unknown>, headers: Record<string, string> = {}): Promise<T> {
    let res: Response;
    try {
      res = await (this.options.fetchFn ?? fetch)(`${this.options.baseUrl ?? RAZORPAY_API_BASE}${path}`, {
        method: 'POST',
        headers: {
          Authorization: `Basic ${Buffer.from(`${this.options.keyId}:${this.options.keySecret}`).toString('base64')}`,
          'Content-Type': 'application/json',
          'User-Agent': 'Mayo-Payments/1.0',
          ...headers,
        },
        body: JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      // Never include the request (it carries customer data) or any header in the error.
      throw new RazorpayError('Could not reach Razorpay. Try again.', 0, 'network_error');
    }
    let json: { error?: { description?: string; code?: string } } & Record<string, unknown>;
    try {
      json = (await res.json()) as typeof json;
    } catch {
      throw new RazorpayError(`Razorpay returned an unreadable response (HTTP ${res.status}).`, res.status, 'bad_response');
    }
    if (!res.ok) throw new RazorpayError(json.error?.description ?? `Razorpay error (HTTP ${res.status}).`, res.status, json.error?.code);
    return json as T;
  }

  createPaymentLink(body: Record<string, unknown>) {
    return this.request<RazorpayPaymentLink>('/v1/payment_links', body);
  }

  refundPayment(paymentId: string, body: { amount: number; receipt: string; notes?: Record<string, string> }, idempotencyKey: string) {
    if (!/^pay_[A-Za-z0-9]+$/.test(paymentId)) throw new RazorpayError('Invalid payment id.', 0, 'invalid_id');
    return this.request<{ id: string }>(`/v1/payments/${paymentId}/refund`, body, { 'X-Refund-Idempotency': idempotencyKey });
  }
}

/** `X-Razorpay-Signature`: hex HMAC-SHA256 of the raw body with the webhook secret. */
export function razorpaySignatureOk(rawBody: Buffer, header: string | undefined, secret: string): boolean {
  if (!secret || !header || !/^[a-f0-9]{64}$/i.test(header)) return false;
  const expected = createHmac('sha256', secret).update(rawBody).digest();
  const given = Buffer.from(header, 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}
