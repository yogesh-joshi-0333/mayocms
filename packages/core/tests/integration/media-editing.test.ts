import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import sharp from 'sharp';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { execGet, execRun } from '../../src/server/db/async-adapter.js';
import { mediaAssets, siteSettings } from '../../src/server/db/schema.js';
import { eq } from 'drizzle-orm';
import {
  deleteMediaAsset,
  getFocalPointsForUrls,
} from '../../src/server/services/media/media-service.js';
import { findMediaReferrers } from '../../src/server/services/media/media-usage.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

describe('B7: media focal point, crop copy, and bulk actions (C18)', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const send = (method: string, path: string, body?: unknown, as = cookie) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        ...(as ? { Cookie: as } : {}),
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
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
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
  it('lets only the uploader or a media:delete holder edit alt text and focal point', async () => {
    const pngBuf = await sharp({ create: { width: 40, height: 40, channels: 3, background: { r: 1, g: 2, b: 3 } } })
      .png()
      .toBuffer();
    const login = async (username: string) => {
      await send('POST', '/api/v1/users', {
        username,
        email: `${username}@example.com`,
        displayName: username,
        password: 'UserSecret123!',
        roleId: 'author',
      });
      const res = await send('POST', '/api/v1/auth/login', { email: username, password: 'UserSecret123!' }, '');
      return (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    };
    const upload = async (as: string) => {
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(pngBuf)], { type: 'image/png' }), 'x.png');
      const res = await fetch(`${baseUrl}/api/v1/media/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: as }, body: form });
      expect(res.status).toBe(201);
      return ((await res.json()) as { data: { id: string } }).data.id;
    };
    const alice = await login('alice');
    const bob = await login('bob');
    const aliceAsset = await upload(alice);
    const bobAsset = await upload(bob);

    expect((await send('PATCH', `/api/v1/media/${aliceAsset}`, { altText: 'hijacked' }, bob)).status).toBe(403);
    expect((await send('PATCH', `/api/v1/media/${aliceAsset}`, { focalPoint: { x: 0, y: 0 } }, bob)).status).toBe(403);
    expect((await send('PATCH', `/api/v1/media/${bobAsset}`, { altText: 'mine' }, bob)).status).toBe(200);

    const bulk = await send('POST', '/api/v1/media/bulk-alt', { ids: [aliceAsset, bobAsset, 'missing-id'], altText: 'bulk' }, bob);
    expect(bulk.status).toBe(200);
    expect(((await bulk.json()) as { data: { updated: number } }).data.updated).toBe(1);

    // Admin holds media:delete and may edit anyone's asset.
    expect((await send('PATCH', `/api/v1/media/${aliceAsset}`, { altText: 'by admin' })).status).toBe(200);

    const { db } = getDatabase();
    const aliceRow = await execGet(db.select().from(mediaAssets).where(eq(mediaAssets.id, aliceAsset)));
    expect(aliceRow?.altText).toBe('by admin');
    const bobRow = await execGet(db.select().from(mediaAssets).where(eq(mediaAssets.id, bobAsset)));
    expect(bobRow?.altText).toBe('bulk');
  });

  it('crops to WebP, finds focal points by URL, and removes the DB row before the files', async () => {
    const pngBuf = await sharp({ create: { width: 60, height: 60, channels: 3, background: { r: 9, g: 9, b: 9 } } })
      .png()
      .toBuffer();
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(pngBuf)], { type: 'image/png' }), 'pic.png');
    const up = await fetch(`${baseUrl}/api/v1/media/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form });
    const asset = ((await up.json()) as { data: { id: string; url: string; variants: { thumbnail: string } } }).data;

    const crop = await send('POST', `/api/v1/media/${asset.id}/crop`, { x: 0, y: 0, width: 0.5, height: 0.5 });
    expect(crop.status).toBe(201);
    const cropped = ((await crop.json()) as { data: { asset: { id: string; originalName: string; variants: { original: string } } } }).data.asset;
    expect(cropped.originalName).toMatch(/-crop\.webp$/);
    expect(cropped.variants.original).toMatch(/\.webp$/);

    expect((await send('PATCH', `/api/v1/media/${asset.id}`, { focalPoint: { x: 0.1, y: 0.9 } })).status).toBe(200);
    const { db } = getDatabase();
    const focal = await getFocalPointsForUrls(db, [asset.variants.thumbnail, '/uploads/nope.webp']);
    expect(focal.get(asset.variants.thumbnail)).toEqual({ x: 0.1, y: 0.9 });
    expect(focal.size).toBe(1);

    let rowPresentDuringFileDelete: boolean | null = null;
    await deleteMediaAsset(db, cropped.id, join(tempBaseDir, 'uploads'), {
      putObject: async () => '',
      getPublicUrl: (k) => k,
      deleteObject: async () => {
        rowPresentDuringFileDelete ??= Boolean(await execGet(db.select().from(mediaAssets).where(eq(mediaAssets.id, cropped.id))));
      },
    });
    expect(rowPresentDuringFileDelete).toBe(false);
  });

  it('refuses to delete a file that is still used (409 MEDIA_IN_USE) unless forced', async () => {
    const pngBuf = await sharp({ create: { width: 20, height: 20, channels: 3, background: { r: 1, g: 2, b: 3 } } }).png().toBuffer();
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(pngBuf)], { type: 'image/png' }), 'used.png');
    const up = await fetch(`${baseUrl}/api/v1/media/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form });
    const asset = ((await up.json()) as { data: { id: string } }).data;
    const { db } = getDatabase();
    await execRun(db.insert(siteSettings).values({ key: 'test_logo_ref', value: `/uploads/${asset.id}.webp` }));

    const blocked = await send('DELETE', `/api/v1/media/${asset.id}`);
    expect(blocked.status).toBe(409);
    const body = (await blocked.json()) as { error: { code: string; details: { referrers: { kind: string; id: string }[] } } };
    expect(body.error.code).toBe('MEDIA_IN_USE');
    expect(body.error.details.referrers).toEqual([expect.objectContaining({ kind: 'setting', id: 'test_logo_ref' })]);
    expect(await findMediaReferrers(db, asset.id)).toHaveLength(1);
    expect(await execGet(db.select().from(mediaAssets).where(eq(mediaAssets.id, asset.id)))).toBeTruthy();

    // bulk delete skips in-use files
    const bulk = await send('POST', '/api/v1/media/bulk-delete', { ids: [asset.id] });
    expect(((await bulk.json()) as { data: { deleted: number } }).data.deleted).toBe(0);

    // Forced delete moves it to the trash; permanent delete from there removes the row.
    expect((await send('DELETE', `/api/v1/media/${asset.id}?force=1`)).status).toBe(200);
    const trashed = await execGet(db.select().from(mediaAssets).where(eq(mediaAssets.id, asset.id)));
    expect(trashed?.deletedAt).toBeTruthy();
    expect((await send('DELETE', `/api/v1/media/${asset.id}?permanent=1&force=1`)).status).toBe(200);
    expect(await execGet(db.select().from(mediaAssets).where(eq(mediaAssets.id, asset.id)))).toBeFalsy();
  });
  it('filters the library by type/missing alt/date and reports stats', async () => {
    const pngBuf = await sharp({ create: { width: 12, height: 12, channels: 3, background: { r: 9, g: 9, b: 9 } } }).png().toBuffer();
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(pngBuf)], { type: 'image/png' }), 'noalt.png');
    expect((await fetch(`${baseUrl}/api/v1/media/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form })).status).toBe(201);

    const list = async (q: string) =>
      ((await (await send('GET', `/api/v1/media?${q}`)).json()) as { data: { items: { originalName: string }[]; pagination: { total: number } } }).data;
    const missing = await list('missingAlt=true');
    expect(missing.items.some((i) => i.originalName === 'noalt.png')).toBe(true);
    expect((await list('type=pdf')).pagination.total).toBe(0);
    expect((await list('type=image')).pagination.total).toBeGreaterThan(0);
    expect((await list('from=2999-01-01')).pagination.total).toBe(0);
    expect((await list('to=2999-01-01')).pagination.total).toBeGreaterThan(0);

    const stats = ((await (await send('GET', '/api/v1/media/stats')).json()) as {
      data: { total: number; totalBytes: number; byType: { image: { count: number } }; missingAlt: number };
    }).data;
    expect(stats.total).toBeGreaterThan(0);
    expect(stats.byType.image.count).toBe(stats.total);
    expect(stats.missingAlt).toBeGreaterThan(0);
  });

  it('turns and flips to a new copy, keeps the original, refuses a no-op', async () => {
    const pngBuf = await sharp({ create: { width: 60, height: 30, channels: 3, background: { r: 10, g: 20, b: 30 } } }).png().toBuffer();
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(pngBuf)], { type: 'image/png' }), 'wide.png');
    const up = await fetch(`${baseUrl}/api/v1/media/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form });
    expect(up.status).toBe(201);
    const orig = ((await up.json()) as { data: { id: string; width: number; height: number } }).data;
    expect([orig.width, orig.height]).toEqual([60, 30]);

    const turnedRes = await send('POST', `/api/v1/media/${orig.id}/transform`, { rotate: 90 });
    expect(turnedRes.status).toBe(201);
    const turned = ((await turnedRes.json()) as { data: { asset: { id: string; width: number; height: number; originalName: string } } }).data.asset;
    expect(turned.id).not.toBe(orig.id);
    expect([turned.width, turned.height]).toEqual([30, 60]);
    expect(turned.originalName).toContain('turned-90');

    const flippedRes = await send('POST', `/api/v1/media/${orig.id}/transform`, { flipHorizontal: true });
    expect(flippedRes.status).toBe(201);
    const flipped = ((await flippedRes.json()) as { data: { asset: { width: number; height: number } } }).data.asset;
    expect([flipped.width, flipped.height]).toEqual([60, 30]);

    expect((await send('POST', `/api/v1/media/${orig.id}/transform`, {})).status).toBe(400);
    expect((await send('POST', `/api/v1/media/${orig.id}/transform`, { rotate: 45 })).status).toBe(400);
    expect((await send('POST', '/api/v1/media/nope/transform', { rotate: 90 })).status).toBe(404);
    // The original is still listed with its first size.
    const list = ((await (await send('GET', '/api/v1/media?limit=100')).json()) as { data: { items: Array<{ id: string; width: number }> } }).data;
    expect(list.items.find((i) => i.id === orig.id)?.width).toBe(60);
  });
});
