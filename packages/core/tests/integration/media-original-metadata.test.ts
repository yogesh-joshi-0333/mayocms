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

// Security follow-up F12: the public "-original" file of an upload must not keep the photo's EXIF data (camera,
// date, and above all the GPS position).
describe('uploaded originals carry no EXIF metadata', () => {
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
    return ((await res.json()) as { data: { variants?: { original?: string } } }).data;
  };
  const fetchOriginal = async (url: string) => Buffer.from(await (await fetch(`${baseUrl}${url}`)).arrayBuffer());

  beforeAll(async () => {
    site = mkdtempSync(join(tmpdir(), 'mayo-exif-'));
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

  it('removes EXIF (GPS, description) from a JPEG original but keeps the picture and its orientation', async () => {
    // 120x60 pixels stored rotated: the EXIF orientation says "turn it", which the cleaned file must apply itself.
    const jpeg = await sharp({ create: { width: 120, height: 60, channels: 3, background: { r: 200, g: 30, b: 30 } } })
      .withMetadata({ orientation: 6, exif: { IFD0: { ImageDescription: 'SECRET-PLACE-NAME' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '51/1 30/1 0/1', GPSLongitudeRef: 'W', GPSLongitude: '0/1 7/1 0/1' } } })
      .jpeg({ quality: 92 })
      .toBuffer();
    const before = await sharp(jpeg).metadata();
    expect(before.exif, 'the test image really has EXIF').toBeTruthy();
    expect(before.orientation, 'and an orientation tag').toBe(6);

    const media = await upload(jpeg, 'photo.jpg', 'image/jpeg');
    const original = await fetchOriginal(media.variants!.original!);
    const meta = await sharp(original).metadata();
    expect(meta.exif).toBeUndefined();
    expect(original.toString('latin1')).not.toContain('SECRET-PLACE-NAME');
    expect(meta.orientation ?? 1).toBe(1);
    expect([meta.width, meta.height]).toEqual([60, 120]); // orientation 6 applied to the pixels
  });

  it('removes metadata from PNG and WebP originals too', async () => {
    const png = await sharp({ create: { width: 20, height: 20, channels: 3, background: '#2563eb' } }).withExif({ IFD0: { ImageDescription: 'PNG-SECRET' } }).png().toBuffer();
    const pngOut = await fetchOriginal((await upload(png, 'a.png', 'image/png')).variants!.original!);
    expect((await sharp(pngOut).metadata()).exif).toBeUndefined();
    expect(pngOut.toString('latin1')).not.toContain('PNG-SECRET');

    const webp = await sharp({ create: { width: 20, height: 20, channels: 3, background: '#2563eb' } }).withExif({ IFD0: { ImageDescription: 'WEBP-SECRET' } }).webp().toBuffer();
    const webpOut = await fetchOriginal((await upload(webp, 'a.webp', 'image/webp')).variants!.original!);
    expect(webpOut.toString('latin1')).not.toContain('WEBP-SECRET');
  });
});
