import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import sharp from 'sharp';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { loadEnvConfig } from '../../src/server/config/env.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import {
  cropMediaAsset,
  listMediaAssets,
  processAndStoreMedia,
} from '../../src/server/services/media/media-service.js';
import { S3StorageProvider } from '../../src/server/services/media/storage-provider.js';

/** Scan B9: with S3 storage, media links must point to the bucket (or CDN), and cropping must work. */
describe('S3 media storage: public links and crop (scan B9)', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const envKeys = ['MAYO_SITE_DIR', 'DATABASE_PATH', 'STORAGE_PROVIDER', 'S3_ENDPOINT', 'S3_BUCKET', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY', 'S3_PUBLIC_URL', 'S3_REGION'] as const;
  const prev = Object.fromEntries(envKeys.map((k) => [k, process.env[k]]));
  const restore = (keys: readonly string[]) => {
    for (const k of keys) {
      if (prev[k] === undefined) delete process.env[k];
      else process.env[k] = prev[k];
    }
  };
  const send = (method: string, path: string, body?: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  /** An in-memory bucket behind the real S3 provider (signed PUT/GET/DELETE). */
  const bucket = new Map<string, Buffer>();
  const requests: Array<{ method: string; url: string; auth: string }> = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = String(init?.method ?? 'GET');
    const headers = (init?.headers ?? {}) as Record<string, string>;
    requests.push({ method, url, auth: headers.Authorization ?? '' });
    if (method === 'PUT') {
      bucket.set(url, Buffer.from(init?.body as Uint8Array));
      return new Response('', { status: 200 });
    }
    if (method === 'DELETE') {
      bucket.delete(url);
      return new Response('', { status: 204 });
    }
    const body = bucket.get(url);
    return body ? new Response(new Uint8Array(body), { status: 200 }) : new Response('NoSuchKey', { status: 404 });
  };
  const s3 = () =>
    new S3StorageProvider(
      {
        endpoint: 'https://s3.example.com',
        region: 'auto',
        bucket: 'site-media',
        accessKeyId: 'AKIDTEST',
        secretAccessKey: 'SECRETTEST',
        publicUrl: 'https://cdn.example.com',
      },
      fakeFetch
    );
  const useS3Env = () => {
    process.env.STORAGE_PROVIDER = 's3';
    process.env.S3_ENDPOINT = 'https://s3.example.com';
    process.env.S3_BUCKET = 'site-media';
    process.env.S3_ACCESS_KEY_ID = 'AKIDTEST';
    process.env.S3_SECRET_ACCESS_KEY = 'SECRETTEST';
    process.env.S3_PUBLIC_URL = 'https://cdn.example.com';
    process.env.S3_REGION = 'auto';
    loadEnvConfig(true);
  };

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-s3-media-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', {
      siteTitle: 'S3 media',
      tagline: 't',
      adminUsername: 'admin',
      adminEmail: 'admin@example.com',
      adminPassword: 'SuperSecret123!',
      databaseType: 'sqlite',
      branding: { brandName: 'Mayo', primaryColor: '#3b82f6' },
    });
    const login = await send('POST', '/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  });

  afterEach(() => {
    restore(envKeys.filter((k) => k !== 'MAYO_SITE_DIR' && k !== 'DATABASE_PATH'));
    loadEnvConfig(true);
  });

  afterAll(() => {
    server?.close();
    closeDatabase();
    restore(envKeys);
    loadEnvConfig(true);
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const png = (w: number, h: number) =>
    sharp({ create: { width: w, height: h, channels: 3, background: { r: 200, g: 40, b: 40 } } }).png().toBuffer();
  const adminId = async () => {
    const res = (await (await send('GET', '/api/v1/users')).json()) as { data: { items: Array<{ id: string }> } };
    return res.data.items[0]!.id;
  };

  it('S3 provider reads objects back with a signed GET', async () => {
    const storage = s3();
    await storage.putObject('2026/12/a.txt', Buffer.from('hello'), 'text/plain');
    expect(storage.getObject).toBeTypeOf('function');
    expect((await storage.getObject!('2026/12/a.txt')).toString()).toBe('hello');
    const get = requests.find((r) => r.method === 'GET' && r.url.endsWith('/site-media/2026/12/a.txt'));
    expect(get?.auth).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIDTEST\//);
    await expect(storage.getObject!('2026/12/missing.txt')).rejects.toThrow(/not found/);
  });

  it('uploaded images link to the bucket URL in the media API, the list and the WordPress API', async () => {
    useS3Env();
    const { db } = getDatabase(process.env.DATABASE_PATH!);
    const asset = await processAndStoreMedia(db, {
      buffer: await png(1200, 800),
      originalName: 'red.png',
      uploadedBy: await adminId(),
      uploadsDir: join(tempBaseDir, 'uploads'),
      storage: s3(),
    });
    expect(asset.url).toBe(`https://cdn.example.com/${asset.fileName}`);
    expect(asset.variants.thumbnail).toMatch(/^https:\/\/cdn\.example\.com\//);

    const listed = await listMediaAssets(db, {});
    expect(listed.items.find((m) => m.id === asset.id)?.url).toBe(asset.url);

    const wp = (await (await send('GET', '/wp-json/wp/v2/media')).json()) as Array<{ slug: string; source_url: string }>;
    expect(wp.find((m) => m.slug === asset.fileName)?.source_url).toBe(asset.url);
  });

  it('cropping an image stored on S3 works and the result links to the bucket', async () => {
    useS3Env();
    const { db } = getDatabase(process.env.DATABASE_PATH!);
    const storage = s3();
    const uploadedBy = await adminId();
    const asset = await processAndStoreMedia(db, {
      buffer: await png(1000, 600),
      originalName: 'wide.png',
      uploadedBy,
      uploadsDir: join(tempBaseDir, 'uploads'),
      storage,
    });
    const cropped = await cropMediaAsset(db, asset.id, { x: 0, y: 0, width: 0.5, height: 0.5 }, uploadedBy, join(tempBaseDir, 'uploads'), storage);
    expect(cropped.width).toBe(500);
    expect(cropped.height).toBe(300);
    expect(cropped.url).toBe(`https://cdn.example.com/${cropped.fileName}`);
  });
});
