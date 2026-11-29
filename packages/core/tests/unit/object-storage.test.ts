import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadEnvConfig } from '../../src/server/config/env.js';
import {
  getStorageProvider,
  LocalStorageProvider,
  S3StorageProvider,
} from '../../src/server/services/media/storage-provider.js';

describe('Feature 6: Object Storage Support (S3-Compatible & Local)', () => {
  const prevProvider = process.env.STORAGE_PROVIDER;
  const prevEndpoint = process.env.S3_ENDPOINT;
  const prevBucket = process.env.S3_BUCKET;
  const prevKey = process.env.S3_ACCESS_KEY_ID;
  const prevSecret = process.env.S3_SECRET_ACCESS_KEY;

  afterEach(() => {
    if (prevProvider === undefined) delete process.env.STORAGE_PROVIDER;
    else process.env.STORAGE_PROVIDER = prevProvider;
    if (prevEndpoint === undefined) delete process.env.S3_ENDPOINT;
    else process.env.S3_ENDPOINT = prevEndpoint;
    if (prevBucket === undefined) delete process.env.S3_BUCKET;
    else process.env.S3_BUCKET = prevBucket;
    if (prevKey === undefined) delete process.env.S3_ACCESS_KEY_ID;
    else process.env.S3_ACCESS_KEY_ID = prevKey;
    if (prevSecret === undefined) delete process.env.S3_SECRET_ACCESS_KEY;
    else process.env.S3_SECRET_ACCESS_KEY = prevSecret;
    loadEnvConfig(true);
  });

  it('stores and deletes files safely via LocalStorageProvider and blocks path traversal', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mayo-local-storage-'));
    try {
      const storage = new LocalStorageProvider(dir);
      const url = await storage.putObject('2026/11/hero.webp', Buffer.from('IMG'), 'image/webp');
      expect(url).toBe('/uploads/2026/11/hero.webp');
      expect(readFileSync(join(dir, '2026', '11', 'hero.webp'), 'utf8')).toBe('IMG');

      await storage.deleteObject('2026/11/hero.webp');
      expect(existsSync(join(dir, '2026', '11', 'hero.webp'))).toBe(false);

      await expect(storage.putObject('../../outside.txt', Buffer.from('bad'), 'text/plain')).rejects.toThrow(
        'escapes uploads root'
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('signs PUT and DELETE requests with AWS SigV4 via S3StorageProvider', async () => {
    const calls: Array<{ url: string; method: string; headers: Record<string, string> }> = [];
    const s3 = new S3StorageProvider(
      {
        endpoint: 'https://s3.example.com',
        region: 'us-east-1',
        bucket: 'mayo-media',
        accessKeyId: 'AKIAEXAMPLE',
        secretAccessKey: 'SECRETEXAMPLE',
        publicUrl: 'https://cdn.example.com',
      },
      async (url, init) => {
        calls.push({
          url: String(url),
          method: String(init?.method ?? 'GET'),
          headers: (init?.headers ?? {}) as Record<string, string>,
        });
        return new Response('', { status: 200 });
      }
    );

    const publicUrl = await s3.putObject('2026/11/pic.webp', Buffer.from('WEBP'), 'image/webp');
    expect(publicUrl).toBe('https://cdn.example.com/2026/11/pic.webp');
    expect(calls[0]?.method).toBe('PUT');
    expect(calls[0]?.url).toBe('https://s3.example.com/mayo-media/2026/11/pic.webp');
    expect(calls[0]?.headers.Authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE\//);
    expect(calls[0]?.headers['x-amz-date']).toMatch(/^\d{8}T\d{6}Z$/);

    await s3.deleteObject('2026/11/pic.webp');
    expect(calls[1]?.method).toBe('DELETE');
  });

  it('selects S3StorageProvider from env config when STORAGE_PROVIDER=s3', () => {
    process.env.STORAGE_PROVIDER = 's3';
    process.env.S3_ENDPOINT = 'https://r2.example.com';
    process.env.S3_BUCKET = 'bucket-1';
    process.env.S3_ACCESS_KEY_ID = 'key-1';
    process.env.S3_SECRET_ACCESS_KEY = 'secret-1';
    loadEnvConfig(true);

    const provider = getStorageProvider('/tmp/uploads');
    expect(provider).toBeInstanceOf(S3StorageProvider);
    expect(provider.getPublicUrl('a/b.png')).toBe('https://r2.example.com/bucket-1/a/b.png');
  });
});
