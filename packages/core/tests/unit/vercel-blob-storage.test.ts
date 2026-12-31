import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadEnvConfig } from '../../src/server/config/env.js';
import {
  getStorageProvider,
  mediaCspSource,
  mediaPublicUrl,
  VercelBlobStorageProvider,
} from '../../src/server/services/media/storage-provider.js';

describe('Vercel Blob media storage', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    loadEnvConfig(true);
  });

  it('saves, reads back and deletes under a fixed address', async () => {
    const blobs = new Map<string, Buffer>();
    const base = 'https://abc123.public.blob.vercel-storage.com/';
    const put = vi.fn(async (key: string, body: Buffer) => void blobs.set(base + key, body));
    const del = vi.fn(async (url: string) => void blobs.delete(url));
    const fetchFn = (async (url: string) => {
      const body = blobs.get(url);
      return body ? new Response(new Uint8Array(body)) : new Response('', { status: 404 });
    }) as unknown as typeof fetch;
    const store = new VercelBlobStorageProvider('store_aBc123', async () => ({ put, del }) as never, fetchFn);

    expect(await store.putObject('/2026/12/a.webp', Buffer.from('IMG'), 'image/webp')).toBe(`${base}2026/12/a.webp`);
    // The media library stores the key only, so the address must not get a random ending.
    expect(put.mock.calls[0]).toEqual([
      '2026/12/a.webp',
      Buffer.from('IMG'),
      { access: 'public', contentType: 'image/webp', addRandomSuffix: false, allowOverwrite: true },
    ]);
    expect((await store.getObject('2026/12/a.webp')).toString()).toBe('IMG');
    await store.deleteObject('2026/12/a.webp');
    await expect(store.getObject('2026/12/a.webp')).rejects.toThrow('not found');
  });

  it('is picked by STORAGE_PROVIDER, and media links and the CSP point to that store only', () => {
    expect(mediaCspSource()).toBe("'self'");
    vi.stubEnv('STORAGE_PROVIDER', 'vercel-blob');
    vi.stubEnv('BLOB_STORE_ID', 'store_aBc123');
    loadEnvConfig(true);
    expect(getStorageProvider('/tmp/uploads')).toBeInstanceOf(VercelBlobStorageProvider);
    expect(mediaPublicUrl('2026/12/a.webp')).toBe('https://abc123.public.blob.vercel-storage.com/2026/12/a.webp');
    expect(mediaCspSource()).toBe("'self' https://abc123.public.blob.vercel-storage.com");
  });

  it('a mistyped public address stops startup naming the setting, instead of silently breaking media links', () => {
    vi.stubEnv('STORAGE_PROVIDER', 's3');
    vi.stubEnv('S3_PUBLIC_URL', 'cdn.example.com');
    expect(() => loadEnvConfig(true)).toThrow(/S3_PUBLIC_URL/);
  });

  it('says what is missing when no store is connected', () => {
    expect(() => new VercelBlobStorageProvider('')).toThrow('BLOB_STORE_ID');
  });
});
