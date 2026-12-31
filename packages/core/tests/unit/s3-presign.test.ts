import { describe, expect, it } from 'vitest';
import { S3StorageProvider } from '../../src/server/services/media/storage-provider.js';

/**
 * Tasks 74/75 foundation: SigV4 presigned GET (private files) and PUT (direct
 * upload), plus HEAD for checking a direct upload before it becomes a media
 * asset. No network and no real credentials: signing is pure, HEAD uses a
 * fake fetch. The two expected signatures were computed independently from
 * the AWS SigV4 query-authentication spec, so they pin the canonical
 * request (path encoding, sorted query, signed headers, UNSIGNED-PAYLOAD).
 */
const NOW = new Date('2026-12-29T12:00:00Z');
const cfg = {
  endpoint: 'https://s3.example.com',
  region: 'eu-central-1',
  bucket: 'mayo-media',
  accessKeyId: 'AKIAEXAMPLE',
  secretAccessKey: 'SECRETEXAMPLE',
  keyPrefix: 'site-a/',
};

describe('S3 presigned URLs (tasks 74/75)', () => {
  it('signs a private GET with an expiry and a signed no-store cache header', async () => {
    const s3 = new S3StorageProvider(cfg);
    const url = new URL(
      await s3.presignGet('2026/12/pic one.webp', {
        expiresInSeconds: 900,
        responseCacheControl: 'private, no-store',
        now: NOW,
      })
    );
    expect(url.origin + url.pathname).toBe('https://s3.example.com/mayo-media/site-a/2026/12/pic%20one.webp');
    expect(url.searchParams.get('X-Amz-Algorithm')).toBe('AWS4-HMAC-SHA256');
    expect(url.searchParams.get('X-Amz-Credential')).toBe('AKIAEXAMPLE/20261229/eu-central-1/s3/aws4_request');
    expect(url.searchParams.get('X-Amz-Date')).toBe('20261229T120000Z');
    expect(url.searchParams.get('X-Amz-Expires')).toBe('900');
    expect(url.searchParams.get('X-Amz-SignedHeaders')).toBe('host');
    expect(url.searchParams.get('response-cache-control')).toBe('private, no-store');
    expect(url.searchParams.get('X-Amz-Signature')).toBe(
      '7482807f6926f22913485f0f8544eb746609349905a26f54c28dbdedaeae179b'
    );
    // The secret itself never travels in the link.
    expect(url.toString()).not.toContain('SECRETEXAMPLE');
  });

  it('signs a direct-upload PUT bound to one content type', async () => {
    const s3 = new S3StorageProvider(cfg);
    const signed = await s3.presignPut('2026/12/pic one.webp', {
      contentType: 'image/webp',
      expiresInSeconds: 600,
      now: NOW,
    });
    const url = new URL(signed.url);
    expect(signed.method).toBe('PUT');
    // The browser must send exactly this header or S3 refuses the upload.
    expect(signed.headers).toEqual({ 'Content-Type': 'image/webp' });
    expect(signed.expiresAt).toBe('2026-12-29T12:10:00.000Z');
    expect(url.searchParams.get('X-Amz-SignedHeaders')).toBe('content-type;host');
    expect(url.searchParams.get('X-Amz-Signature')).toBe(
      '6a5c7272ebc0e2a4dfb2fcff236ed06c496d6c6c8fa15749405618f0fcb3db06'
    );
  });

  it('signs the safe response disposition into a private GET (task 29)', async () => {
    const s3 = new S3StorageProvider(cfg);
    const pdf = new URL(await s3.presignGet('2026/12/doc.pdf', { now: NOW }));
    expect(pdf.searchParams.get('response-content-disposition')).toBe('inline');
    const svg = new URL(await s3.presignGet('2026/12/logo.svg', { now: NOW, responseContentType: 'image/svg+xml' }));
    expect(svg.searchParams.get('response-content-disposition')).toBe('attachment');
    expect(svg.searchParams.get('response-content-type')).toBe('image/svg+xml');
    const plain = new URL(await s3.presignGet('2026/12/doc.pdf', { now: NOW, responseContentDisposition: null }));
    expect(plain.searchParams.get('response-content-disposition')).toBeNull();
  });

  it('refuses expiries SigV4 cannot honour instead of minting a dead or endless link', async () => {
    const s3 = new S3StorageProvider(cfg);
    await expect(s3.presignGet('a.webp', { expiresInSeconds: 0, now: NOW })).rejects.toThrow(/expiry/i);
    await expect(s3.presignGet('a.webp', { expiresInSeconds: 7 * 24 * 3600 + 1, now: NOW })).rejects.toThrow(/expiry/i);
    await expect(s3.presignPut('a.webp', { contentType: 'image/webp', expiresInSeconds: 1.5, now: NOW })).rejects.toThrow(
      /expiry/i
    );
  });

  it('HEAD reports size, type and etag of an uploaded object, and null when it is not there', async () => {
    const calls: Array<{ method: string; auth: string }> = [];
    const fakeFetch = (async (_url: string, init?: RequestInit) => {
      calls.push({
        method: String(init?.method ?? 'GET'),
        auth: String((init?.headers as Record<string, string>)?.Authorization ?? ''),
      });
      if (calls.length === 1) {
        return new Response(null, {
          status: 200,
          headers: { 'content-length': '12345', 'content-type': 'image/webp', etag: '"abc123"' },
        });
      }
      return new Response('NoSuchKey', { status: 404 });
    }) as unknown as typeof fetch;
    const s3 = new S3StorageProvider(cfg, fakeFetch);
    await expect(s3.headObject('2026/12/pic.webp')).resolves.toEqual({
      size: 12345,
      contentType: 'image/webp',
      etag: 'abc123',
    });
    expect(calls[0]?.method).toBe('HEAD');
    expect(calls[0]?.auth).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE\//);
    await expect(s3.headObject('2026/12/missing.webp')).resolves.toBeNull();
  });
});
