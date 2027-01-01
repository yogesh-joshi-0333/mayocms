import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadEnvConfig } from '../../src/server/config/env.js';
import { createDatabase } from '../../src/server/db/client.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import { customPostTypes, mediaAssets, roles, users } from '../../src/server/db/schema.js';
import { migrateMediaStorage } from '../../src/server/services/media/media-migrate.js';
import {
  LocalStorageProvider,
  S3StorageProvider,
  VercelBlobStorageProvider,
  mediaPublicUrl,
  type StorageProvider,
} from '../../src/server/services/media/storage-provider.js';

/**
 * Tasks 74/75 leftovers that need no live bucket: the signed request, the
 * presigned link and the public link must all name the same object under
 * the same prefix; a direct upload must be checkable (HEAD + first bytes)
 * before it becomes public; media:migrate must copy variant files whose
 * frozen addresses are percent-encoded. Fake fetch / memory storage only.
 */
const cfg = {
  endpoint: 'https://s3.example.com',
  region: 'eu-central-1',
  bucket: 'mayo-media',
  accessKeyId: 'AKIAEXAMPLE',
  secretAccessKey: 'SECRETEXAMPLE',
  keyPrefix: 'site-a/',
};
const NOW = new Date('2026-12-29T12:00:00Z');

afterEach(() => {
  delete process.env.MEDIA_BASE_URL;
  loadEnvConfig(true);
});

describe('S3 key agreement (task 74)', () => {
  it('header-signed PUT and presigned GET name the same object for an imported percent-encoded key', async () => {
    const urls: string[] = [];
    const f = (async (u: string) => (urls.push(String(u)), new Response('', { status: 200 }))) as unknown as typeof fetch;
    const s3 = new S3StorageProvider(cfg, f);
    // Imported/older keys can already carry %XX escapes; putObject decodes
    // once, so the object is "pic one.webp" — the presigned link must not
    // double-encode it into a different object ("pic%20one.webp").
    await s3.putObject('2026/12/pic%20one.webp', Buffer.from('x'), 'image/webp');
    const signed = new URL(await s3.presignGet('2026/12/pic%20one.webp', { now: NOW }));
    expect(urls[0]).toBe('https://s3.example.com/mayo-media/site-a/2026/12/pic%20one.webp');
    expect(signed.origin + signed.pathname).toBe(urls[0]);
    const put = new URL((await s3.presignPut('2026/12/pic%20one.webp', { contentType: 'image/webp', now: NOW })).url);
    expect(put.origin + put.pathname).toBe(urls[0]);
  });

  it('header-signed requests URI-encode sub-delims the SigV4 way, like presigning does', async () => {
    const seen: Array<{ url: string; auth: string }> = [];
    const f = (async (u: string, init?: RequestInit) => {
      seen.push({ url: String(u), auth: String((init?.headers as Record<string, string>)?.Authorization ?? '') });
      return new Response('', { status: 200 });
    }) as unknown as typeof fetch;
    const s3 = new S3StorageProvider(cfg, f);
    await s3.putObject("2026/12/it's (1)!.webp", Buffer.from('x'), 'image/webp');
    expect(seen[0]?.url).toBe('https://s3.example.com/mayo-media/site-a/2026/12/it%27s%20%281%29%21.webp');
    const signed = new URL(await s3.presignGet("2026/12/it's (1)!.webp", { now: NOW }));
    expect(signed.origin + signed.pathname).toBe(seen[0]?.url);
  });

  it('a bucket or endpoint that would climb out of the prefix is refused plainly', () => {
    expect(() => new S3StorageProvider({ ...cfg, bucket: 'mayo-media/../../other' })).toThrow(/bucket/i);
    expect(() => new S3StorageProvider({ ...cfg, bucket: 'mayo media' })).toThrow(/bucket/i);
    expect(() => new S3StorageProvider({ ...cfg, endpoint: 'https://s3.example.com/?x=1' })).toThrow(/endpoint/i);
    expect(() => new S3StorageProvider({ ...cfg, endpoint: 'https://user:pass@s3.example.com' })).toThrow(/endpoint/i);
    expect(() => new S3StorageProvider({ ...cfg, region: '' })).toThrow(/region/i);
  });

  it('presignPut refuses a content type that cannot travel in a signed header', async () => {
    const s3 = new S3StorageProvider(cfg);
    await expect(s3.presignPut('a.webp', { contentType: 'image/webp\r\nx-evil: 1', now: NOW })).rejects.toThrow(/content type/i);
    await expect(s3.presignPut('a.webp', { contentType: '', now: NOW })).rejects.toThrow(/content type/i);
  });

  it('a retried 500 response body is cancelled so the connection is freed', async () => {
    let calls = 0;
    let cancelled = 0;
    const f = (async () => {
      calls += 1;
      if (calls === 1) {
        const body = new ReadableStream({ cancel: () => { cancelled += 1; } });
        return new Response(body, { status: 500 });
      }
      return new Response('', { status: 200 });
    }) as unknown as typeof fetch;
    await new S3StorageProvider(cfg, f).putObject('a.png', Buffer.from('x'), 'image/png');
    expect(calls).toBe(2);
    expect(cancelled).toBe(1);
  });

  it('MEDIA_BASE_URL with a query or fragment still appends the key to the path', () => {
    process.env.MEDIA_BASE_URL = 'https://cdn.test/m/?v=1#top';
    loadEnvConfig(true);
    expect(mediaPublicUrl('2026/12/a.png')).toBe('https://cdn.test/m/2026/12/a.png');
  });
});

describe('direct-upload checking without live storage (task 75)', () => {
  it('S3 range read returns only the first bytes, signed, for magic-byte sniffing', async () => {
    const seen: Array<{ url: string; headers: Record<string, string> }> = [];
    const f = (async (u: string, init?: RequestInit) => {
      seen.push({ url: String(u), headers: (init?.headers ?? {}) as Record<string, string> });
      return new Response(Buffer.from('WEBP'), { status: 206, headers: { 'content-range': 'bytes 0-3/100' } });
    }) as unknown as typeof fetch;
    const s3 = new S3StorageProvider(cfg, f);
    const head = await s3.getObjectRange('pending/u1/x.webp', 0, 3);
    expect(head.toString()).toBe('WEBP');
    expect(seen[0]?.url).toBe('https://s3.example.com/mayo-media/site-a/pending/u1/x.webp');
    expect(seen[0]?.headers.range).toBe('bytes=0-3');
    expect(seen[0]?.headers.Authorization).toMatch(/SignedHeaders=[^,]*range/);
    await expect(s3.getObjectRange('pending/u1/x.webp', 5, 2)).rejects.toThrow(/range/i);
    await expect(s3.getObjectRange('../escape.webp', 0, 3)).rejects.toThrow(/escapes/);
  });

  it('local and Blob storages answer HEAD, so migrate/direct checks need no full download', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mayo-head-'));
    try {
      writeFileSync(join(dir, 'a.webp'), '12345');
      const local = new LocalStorageProvider(dir);
      await expect(local.headObject('a.webp')).resolves.toMatchObject({ size: 5 });
      await expect(local.headObject('missing.webp')).resolves.toBeNull();
      await expect(local.getObjectRange('a.webp', 1, 3)).resolves.toEqual(Buffer.from('234'));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    const blobFetch = (async (_u: string, init?: RequestInit) => {
      expect(init?.method).toBe('HEAD');
      return new Response(null, { status: 200, headers: { 'content-length': '42', 'content-type': 'image/webp' } });
    }) as unknown as typeof fetch;
    const blob = new VercelBlobStorageProvider('store_abc123', async () => ({ put: async () => ({}), del: async () => {} }) as never, blobFetch);
    await expect(blob.headObject('2026/12/a.webp')).resolves.toMatchObject({ size: 42, contentType: 'image/webp' });
  });
});

describe('media:migrate variant keys (task 74)', () => {
  it('copies variants whose frozen addresses are percent-encoded, and top-level files', async () => {
    const { db, close } = createDatabase(':memory:');
    try {
      runMigrations(db);
      const now = new Date().toISOString();
      await db.insert(roles).values({ id: 'super-admin', name: 'Super Admin', description: 'All', isSystem: true });
      await db.insert(customPostTypes).values({ id: 'cpt-post', slug: 'post', singularName: 'Post', pluralName: 'Posts', isPublic: true, hasArchive: true, isSystem: true });
      await db.insert(users).values({ id: 'u1', username: 'admin', email: 'a@example.com', passwordHash: 'x', displayName: 'Admin', roleId: 'super-admin', createdAt: now, updatedAt: now });
      await db.insert(mediaAssets).values({
        id: 'm1', fileName: '2026/01/pic one.webp', originalName: 'pic one.jpg', mimeType: 'image/webp', fileSize: 4,
        variantsJson: JSON.stringify({ thumbnail: '/uploads/2026/01/pic%20one-thumb.webp' }),
        uploadedBy: 'u1', createdAt: now,
      });
      await db.insert(mediaAssets).values({
        id: 'm2', fileName: 'top.webp', originalName: 'top.jpg', mimeType: 'image/webp', fileSize: 3,
        variantsJson: JSON.stringify({ thumbnail: 'https://cdn.example/top-thumb.webp' }),
        uploadedBy: 'u1', createdAt: now,
      });
      const memory = (seed: Record<string, Buffer>): StorageProvider & { files: Map<string, Buffer> } => {
        const files = new Map(Object.entries(seed));
        return {
          files,
          putObject: async (key, body) => { files.set(key, Buffer.from(body)); return `/uploads/${key}`; },
          getObject: async (key) => {
            const found = files.get(key);
            if (!found) throw new Error(`Storage object '${key}' not found.`);
            return Buffer.from(found);
          },
          deleteObject: async (key) => { files.delete(key); },
          getPublicUrl: (key) => `/uploads/${key}`,
        };
      };
      // A variant address that decodes to a climb out of the asset folder
      // must be refused and counted, never copied from/to outside it.
      await db.insert(mediaAssets).values({
        id: 'm3', fileName: '2026/01/ok.webp', originalName: 'ok.jpg', mimeType: 'image/webp', fileSize: 2,
        variantsJson: JSON.stringify({ thumbnail: '/uploads/2026/01/%2e%2e%2fsecret.webp' }),
        uploadedBy: 'u1', createdAt: now,
      });
      const source = memory({
        '2026/01/pic one.webp': Buffer.from('main'),
        '2026/01/pic one-thumb.webp': Buffer.from('th'),
        'top.webp': Buffer.from('top'),
        'top-thumb.webp': Buffer.from('tt'),
        '2026/01/ok.webp': Buffer.from('ok'),
        'secret.webp': Buffer.from('no'),
      });
      const target = memory({});
      const report = await migrateMediaStorage(db, source, target, {});
      expect(report).toMatchObject({ assets: 3, objects: 5, copied: 5, missing: 0, failed: 1 });
      expect([...target.files.keys()].sort()).toEqual([
        '2026/01/ok.webp', '2026/01/pic one-thumb.webp', '2026/01/pic one.webp', 'top-thumb.webp', 'top.webp',
      ]);
    } finally {
      close();
    }
  });
});
