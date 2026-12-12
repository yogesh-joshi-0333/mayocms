import { describe, it, expect } from 'vitest';
import { encodeForm, keyMode, signStripePayload, StripeClient, verifyStripeSignature, WebhookSignatureError } from '../../src/server/services/payments/stripe.js';

const SECRET = 'whsec_test_secret_value';
const BODY = '{"id":"evt_1","type":"checkout.session.completed"}';
const NOW = 1_800_000_000;

describe('Stripe webhook signature', () => {
  const ok = (header: string, body = BODY, secret = SECRET, now = NOW) => () => verifyStripeSignature(body, header, secret, { nowSeconds: now });

  it('accepts a valid signature, also when two v1 values are present (secret rotation)', () => {
    const good = signStripePayload(BODY, SECRET, NOW);
    expect(ok(good)).not.toThrow();
    const rotated = `${good},v1=${'0'.repeat(64)}`;
    expect(ok(rotated)).not.toThrow();
    expect(ok(`t=${NOW},v1=${'1'.repeat(64)},${good.split(',')[1]}`)).not.toThrow();
  });

  it('rejects a wrong secret, a changed body, a missing or malformed header', () => {
    const good = signStripePayload(BODY, SECRET, NOW);
    expect(ok(signStripePayload(BODY, 'whsec_other', NOW))).toThrow(WebhookSignatureError);
    expect(ok(good, BODY.replace('evt_1', 'evt_2'))).toThrow(WebhookSignatureError);
    for (const bad of ['', 'garbage', `t=${NOW}`, `v1=${'a'.repeat(64)}`, `t=abc,v1=${'a'.repeat(64)}`, `t=${NOW},v1=short`]) {
      expect(ok(bad), bad).toThrow(WebhookSignatureError);
    }
    expect(() => verifyStripeSignature(BODY, undefined, SECRET)).toThrow(WebhookSignatureError);
    expect(() => verifyStripeSignature(BODY, good, '')).toThrow(/not configured/);
  });

  it('rejects old and future timestamps (replay protection) but keeps a 5 minute window', () => {
    const header = signStripePayload(BODY, SECRET, NOW);
    expect(ok(header, BODY, SECRET, NOW + 299)).not.toThrow();
    expect(ok(header, BODY, SECRET, NOW + 301)).toThrow(/replay/);
    expect(ok(header, BODY, SECRET, NOW - 301)).toThrow(/replay/);
  });

  it('verifies the raw bytes: a re-serialised body does not match', () => {
    const header = signStripePayload('{"a":1,"b":2}', SECRET, NOW);
    expect(ok(header, '{"b":2,"a":1}')).toThrow(WebhookSignatureError);
    expect(ok(header, '{"a": 1, "b": 2}')).toThrow(WebhookSignatureError);
  });
});

describe('Stripe helpers', () => {
  it('detects test and live keys and refuses anything else', () => {
    expect(keyMode('sk_test_abc123')).toBe('test');
    expect(keyMode('rk_live_abc123')).toBe('live');
    expect(keyMode('pk_test_abc123')).toBeNull();
    expect(keyMode('sk_test_')).toBeNull();
    expect(() => new StripeClient({ secretKey: 'nope' })).toThrow(/not valid/);
  });

  it('form-encodes nested data like Stripe expects', () => {
    expect(encodeForm({ mode: 'payment', line_items: [{ quantity: 2, price_data: { currency: 'usd', unit_amount: 500 } }], metadata: { order_id: 'a b' }, skip: undefined })).toBe(
      'mode=payment&line_items%5B0%5D%5Bquantity%5D=2&line_items%5B0%5D%5Bprice_data%5D%5Bcurrency%5D=usd&line_items%5B0%5D%5Bprice_data%5D%5Bunit_amount%5D=500&metadata%5Border_id%5D=a%20b'
    );
  });

  it('sends the key as a bearer token, writes with an idempotency key, never follows redirects, and hides details on failure', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const client = new StripeClient({
      secretKey: 'sk_test_abc123',
      fetchFn: (async (url: string, init: RequestInit) => {
        calls.push({ url, init });
        return new Response(JSON.stringify({ id: 'cs_test_1', url: 'https://checkout.stripe.com/c/pay/cs_test_1' }), { status: 200 });
      }) as unknown as typeof fetch,
    });
    await client.createCheckoutSession({ mode: 'payment' }, 'key-1');
    const headers = calls[0]!.init.headers as Record<string, string>;
    expect(calls[0]!.url).toBe('https://api.stripe.com/v1/checkout/sessions');
    expect(headers.Authorization).toBe('Bearer sk_test_abc123');
    expect(headers['Idempotency-Key']).toBe('key-1');
    expect(calls[0]!.init.redirect).toBe('error');

    const failing = new StripeClient({
      secretKey: 'sk_test_abc123',
      fetchFn: (async () => {
        throw new Error('connect ECONNREFUSED with Bearer sk_test_abc123');
      }) as unknown as typeof fetch,
    });
    const err = await failing.retrieveCheckoutSession('cs_test_1').catch((e: Error) => e);
    expect(String((err as Error).message)).not.toContain('sk_test');
    await expect(client.retrieveCheckoutSession('../../etc')).rejects.toThrow(/Invalid checkout session id/);
  });
});
