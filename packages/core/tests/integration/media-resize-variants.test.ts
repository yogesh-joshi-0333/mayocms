import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import sharp from 'sharp';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

// #26: every image upload is turned into WebP and three sizes by the server (sharp), and big pictures are not enlarged.
describe('image uploads become WebP with responsive sizes', () => {
  let site: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const upload = async (buffer: Buffer, name: string, type: string) => {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(buffer)], { type }), name);
    const res = await fetch(`${baseUrl}/api/v1/media/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form });
    expect(res.status).toBe(201);
    return ((await res.json()) as { data: { mimeType: string; width: number; variants: { thumbnail: string; medium: string; large: string } } }).data;
  };

  beforeAll(async () => {
    site = mkdtempSync(join(tmpdir(), 'mayo-resize-'));
    process.env.MAYO_SITE_DIR = site;
    process.env.DATABASE_PATH = join(site, 'data', 'mayo.db');
    resetRateLimiters();
    server = (await createApp({ logger: pino({ level: 'silent' }) })).listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const send = (path: string, body: unknown) => fetch(`${baseUrl}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: baseUrl }, body: JSON.stringify(body) });
    await send('/api/v1/setup/install', { siteTitle: 'E', adminUsername: 'admin', adminEmail: 'a@e.test', adminPassword: 'Password123' });
    cookie = ((await send('/api/v1/auth/login', { email: 'admin', password: 'Password123' })).headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  }, 120_000);

  afterAll(() => {
    server?.close();
    closeDatabase();
    for (const [k, v] of [['MAYO_SITE_DIR', prev.site], ['DATABASE_PATH', prev.db]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(site, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const meta = async (url: string) => {
    const res = await fetch(`${baseUrl}${url}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('image/webp');
    return sharp(Buffer.from(await res.arrayBuffer())).metadata();
  };

  it('makes a WebP main file plus thumbnail 300, medium 800 and large 1400 from a big PNG', async () => {
    const png = await sharp({ create: { width: 2400, height: 1200, channels: 3, background: '#2563eb' } }).png().toBuffer();
    const media = await upload(png, 'big.png', 'image/png');
    expect(media.mimeType).toBe('image/webp');
    expect(media.width).toBe(1920);
    const thumb = await meta(media.variants.thumbnail);
    expect([thumb.format, thumb.width, thumb.height]).toEqual(['webp', 300, 300]);
    expect((await meta(media.variants.medium)).width).toBe(800);
    expect((await meta(media.variants.large)).width).toBe(1400);
  });

  it('never enlarges a small picture', async () => {
    const jpg = await sharp({ create: { width: 200, height: 100, channels: 3, background: '#cc3333' } }).jpeg().toBuffer();
    const media = await upload(jpg, 'small.jpg', 'image/jpeg');
    expect(media.width).toBe(200);
    expect((await meta(media.variants.medium)).width).toBe(200);
    expect((await meta(media.variants.large)).width).toBe(200);
  });
});
