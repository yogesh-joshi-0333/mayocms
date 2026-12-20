import { describe, expect, it } from 'vitest';
import { assertAiUrlAllowed, guardedAiFetch, providerErrorDetail } from '../../src/server/services/ai/ai-http.js';

// Security follow-up F15: the AI provider address is set by an admin, but a request to it must not become a way to
// reach the server's own network, follow redirects there, or print what it answers.
const publicLookup = async () => ['93.184.216.34'];
const privateLookup = async () => ['10.0.0.5'];

describe('AI provider address', () => {
  it('accepts a public https address', async () => {
    await expect(assertAiUrlAllowed('https://api.example.com/v1/chat/completions', { lookup: publicLookup })).resolves.toBeInstanceOf(URL);
  });

  it('refuses private, loopback and link-local targets, written as IPs or resolving to them', async () => {
    for (const url of ['https://127.0.0.1/v1', 'https://169.254.169.254/latest/meta-data', 'https://[::1]/v1', 'https://10.1.2.3/v1', 'https://192.168.0.9/v1']) {
      await expect(assertAiUrlAllowed(url, { lookup: publicLookup }), url).rejects.toMatchObject({ code: 'AI_PROVIDER_BLOCKED' });
    }
    await expect(assertAiUrlAllowed('https://internal.example.com/v1', { lookup: privateLookup })).rejects.toMatchObject({ code: 'AI_PROVIDER_BLOCKED' });
    await expect(assertAiUrlAllowed('http://localhost:11434/v1', { lookup: async () => ['127.0.0.1'] })).rejects.toMatchObject({ code: 'AI_PROVIDER_BLOCKED' });
  });

  it('allows a private address (a model on your own network) only when the owner opted in', async () => {
    await expect(assertAiUrlAllowed('http://localhost:11434/v1', { allowPrivate: true, lookup: async () => ['127.0.0.1'] })).resolves.toBeInstanceOf(URL);
    await expect(assertAiUrlAllowed('http://api.example.com/v1', { lookup: publicLookup })).rejects.toMatchObject({ code: 'AI_PROVIDER_BLOCKED' }); // plain http to a public host
  });

  it('never follows a redirect', async () => {
    const seen: RequestInit[] = [];
    const f = guardedAiFetch({ lookup: publicLookup, fetchImpl: async (_u, init) => (seen.push(init ?? {}), new Response('{}')) });
    await f('https://api.example.com/v1/chat/completions', { method: 'POST' });
    expect(seen[0]?.redirect).toBe('error');
    await expect(f('https://10.0.0.1/x', { method: 'POST' })).rejects.toMatchObject({ code: 'AI_PROVIDER_BLOCKED' });
  });
});

describe('provider error text', () => {
  it('shows only a short message from a JSON error, never a raw body, and never the key', () => {
    expect(providerErrorDetail('{"error":{"message":"Invalid API key sk-secret-1"}}', 'sk-secret-1')).toBe('Invalid API key ***');
    expect(providerErrorDetail('{"error":"rate limited"}', undefined)).toBe('rate limited');
    expect(providerErrorDetail('<html>internal admin page with secrets</html>', undefined)).toBe('');
    expect(providerErrorDetail('{"error":{"message":"' + 'x'.repeat(500) + '"}}', undefined).length).toBeLessThanOrEqual(160);
  });
});
