import { createHmac, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { signWebhookPayload } from '../../src/server/services/webhooks/webhook-service.js';

// Task 146: the documented receiver snippet must actually verify what Mayo
// signs — current secret, previous secret during the 24h rotation window,
// and nothing else. The snippet is read out of the docs and run, so the
// docs cannot drift from the signer.
function documentedVerify(): (
  secret: string,
  headers: Record<string, string>,
  rawBody: string,
  previousSecret?: string
) => boolean {
  const doc = readFileSync(join(__dirname, '../../../../docs/site/src/content/docs/reference/rest-api.mdx'), 'utf8');
  const block = [...doc.matchAll(/```js\n([\s\S]*?)```/g)].map((m) => m[1]!).find((code) => code.includes('x-mayo-signature-256'));
  expect(block, 'webhook verification snippet in rest-api.mdx').toBeTruthy();
  const body = block!.replace(/^import .*$/m, '');
  const factory = new Function('createHmac', 'timingSafeEqual', `${body}\nreturn verify;`);
  return factory(createHmac, timingSafeEqual) as ReturnType<typeof documentedVerify>;
}

describe('documented webhook verification snippet (task 146)', () => {
  const verify = documentedVerify();
  const rawBody = JSON.stringify({ id: 'd1', event: 'save_post', timestamp: 'x', data: { postId: 'p1' } });
  const now = String(Math.floor(Date.now() / 1000));

  it('accepts the current secret and rejects a tampered body', () => {
    const headers = { 'x-mayo-timestamp': now, 'x-mayo-signature-256': signWebhookPayload('current-secret', now, rawBody) };
    expect(verify('current-secret', headers, rawBody)).toBe(true);
    expect(verify('current-secret', headers, `${rawBody} `)).toBe(false);
    expect(verify('wrong-secret', headers, rawBody)).toBe(false);
  });

  it('accepts the previous secret during rotation, via its own header', () => {
    const headers = {
      'x-mayo-timestamp': now,
      'x-mayo-signature-256': signWebhookPayload('new-secret', now, rawBody),
      'x-mayo-signature-previous-256': signWebhookPayload('old-secret', now, rawBody),
    };
    // Receiver that has not switched yet: only the previous signature is
    // checked against the previous secret, and it passes.
    const previousOnly = { 'x-mayo-timestamp': now, 'x-mayo-signature-previous-256': headers['x-mayo-signature-previous-256'] };
    expect(verify('new-secret', previousOnly, rawBody, 'old-secret')).toBe(true);
    expect(verify('new-secret', previousOnly, rawBody, 'wrong-secret')).toBe(false);
    // The previous header alone does not pass as the current signature.
    expect(verify('old-secret', { 'x-mayo-timestamp': now, 'x-mayo-signature-previous-256': headers['x-mayo-signature-previous-256'] }, rawBody)).toBe(false);
  });

  it('rejects stale timestamps', () => {
    const old = String(Math.floor(Date.now() / 1000) - 3600);
    const headers = { 'x-mayo-timestamp': old, 'x-mayo-signature-256': signWebhookPayload('current-secret', old, rawBody) };
    expect(verify('current-secret', headers, rawBody)).toBe(false);
  });
});
