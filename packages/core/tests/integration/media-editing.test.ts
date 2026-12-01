import { describe, it, expect, beforeAll, afterAll } from 'vitest';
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

describe('B7: media focal point, crop copy, and bulk actions (C18)', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const send = (method: string, path: string, body?: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-b7-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    await send('POST', '/api/v1/setup/install', {
      siteTitle: 'Media Edit',
      tagline: 't',
      adminUsername: 'admin',
      adminEmail: 'admin@example.com',
      adminPassword: 'SuperSecret123!',
      databaseType: 'sqlite',
      branding: { brandName: 'Mayo', primaryColor: '#2563eb' },
    });
    const login = await send('POST', '/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  });

  afterAll(() => {
    server?.close();
    closeDatabase();
    process.env.MAYO_SITE_DIR = prev.site;
    process.env.DATABASE_PATH = prev.db;
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('sets focal point, crops to a new asset without overwriting original, and performs bulk alt & delete', async () => {
    const pngBuf = await sharp({
      create: { width: 100, height: 100, channels: 3, background: { r: 37, g: 99, b: 235 } },
    })
      .png()
      .toBuffer();

    const uploadOne = async (name: string) => {
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(pngBuf)], { type: 'image/png' }), name);
      const res = await fetch(`${baseUrl}/api/v1/media/upload`, {
        method: 'POST',
        headers: { Origin: baseUrl, Cookie: cookie },
        body: form,
      });
      expect(res.status).toBe(201);
      return ((await res.json()) as { data: { id: string; url: string; width: number; height: number } }).data;
    };

    const orig = await uploadOne('square.png');

    // Invalid focal point rejected
    expect((await send('PATCH', `/api/v1/media/${orig.id}`, { focalPoint: { x: 1.5, y: 0.5 } })).status).toBe(400);

    // Valid focal point saved
    const fpRes = await send('PATCH', `/api/v1/media/${orig.id}`, { focalPoint: { x: 0.25, y: 0.75 } });
    expect(fpRes.status).toBe(200);
    const fpAsset = ((await fpRes.json()) as { data: { asset: { focalPoint: { x: number; y: number } } } }).data.asset;
    expect(fpAsset.focalPoint).toEqual({ x: 0.25, y: 0.75 });

    // Crop creates a NEW asset and keeps original untouched
    const cropRes = await send('POST', `/api/v1/media/${orig.id}/crop`, {
      x: 0,
      y: 0,
      width: 0.5,
      height: 0.5,
    });
    expect(cropRes.status).toBe(201);
    const cropped = ((await cropRes.json()) as { data: { asset: { id: string; width: number; height: number } } }).data.asset;
    expect(cropped.id).not.toBe(orig.id);
    expect(cropped.width).toBe(50);
    expect(cropped.height).toBe(50);

    // Bulk alt text
    const bulkAltRes = await send('POST', '/api/v1/media/bulk-alt', {
      ids: [orig.id, cropped.id],
      altText: 'Bulk updated alt',
    });
    expect(bulkAltRes.status).toBe(200);

    const listAfterAlt = (await (await send('GET', '/api/v1/media')).json()) as {
      data: { items: Array<{ id: string; altText: string | null }> };
    };
    expect(listAfterAlt.data.items.find((i) => i.id === orig.id)?.altText).toBe('Bulk updated alt');
    expect(listAfterAlt.data.items.find((i) => i.id === cropped.id)?.altText).toBe('Bulk updated alt');

    // Bulk delete
    const bulkDelRes = await send('POST', '/api/v1/media/bulk-delete', {
      ids: [orig.id, cropped.id],
    });
    expect(bulkDelRes.status).toBe(200);

    const listAfterDel = (await (await send('GET', '/api/v1/media')).json()) as {
      data: { items: unknown[] };
    };
    expect(listAfterDel.data.items.length).toBe(0);
  });
});
