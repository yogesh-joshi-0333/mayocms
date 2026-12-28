import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import pino from 'pino';
import sharp from 'sharp';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { sqlFor } from '../../src/server/services/schema/model-service.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

// Tasks 63/64/66: media usage, unused/duplicate filters, caption/title/description,
// checksum duplicate detection, replace-file, quota, media:read, list validation/sort,
// bulk-delete per-item results.
interface Asset {
  id: string; url: string; originalName: string; fileSize: number; width: number; height: number;
  altText: string | null; folderId: string | null; title: string | null; caption: string | null;
  description: string | null; checksum: string | null; duplicateOf: string | null;
}
interface ApiJson {
  data: Asset & {
    asset: Asset; items: Asset[]; folder: { id: string }; inUse: boolean;
    referrers: Array<{ kind: string; id: string; label: string }>;
    unused: number; duplicateCopies: number; quotaBytes: number | null; remainingBytes: number | null;
    deleted: number; results: Array<{ id: string; deleted: boolean; code?: string; referrers?: unknown[] }>;
  };
  error: { code: string };
}

describe('media library v2 (63/64/66)', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const send = async (method: string, path: string, body?: unknown, as = cookie) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(as ? { Cookie: as } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, json: (await res.json().catch(() => ({}))) as ApiJson, headers: res.headers };
  };
  const png = (w: number, h: number, r: number) =>
    sharp({ create: { width: w, height: h, channels: 3, background: { r, g: 40, b: 90 } } }).png().toBuffer();
  const upload = async (buf: Buffer, name: string, path = '/api/v1/media/upload') => {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(buf)], { type: 'image/png' }), name);
    const res = await fetch(`${baseUrl}${path}`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form });
    return { status: res.status, json: (await res.json().catch(() => ({}))) as ApiJson };
  };

  let first: Asset;
  let dupe: Asset;
  let other: Asset;
  let firstBuf: Buffer;

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-media-v2-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', {
      siteTitle: 'Media V2', tagline: 't', adminUsername: 'admin', adminEmail: 'admin@example.com',
      adminPassword: 'SuperSecret123!', databaseType: 'sqlite', branding: { brandName: 'Mayo', primaryColor: '#2563eb' },
    }, '');
    const login = await send('POST', '/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' }, '');
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    expect(cookie).toBeTruthy();
    firstBuf = await png(100, 100, 200);
    first = (await upload(firstBuf, 'alpha.png')).json.data;
    dupe = (await upload(firstBuf, 'alpha-copy.png')).json.data;
    other = (await upload(await png(60, 60, 10), '100%_done.png')).json.data;
  });

  afterAll(() => {
    server?.close();
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR; else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('stores a sha256 checksum and flags an identical upload as a duplicate', () => {
    const sha = createHash('sha256').update(firstBuf).digest('hex');
    expect(first.checksum).toBe(sha);
    expect(first.duplicateOf).toBeNull();
    expect(dupe.checksum).toBe(sha);
    expect(dupe.duplicateOf).toBe(first.id);
  });

  it('saves title/caption/description and finds the file by caption; search treats % literally', async () => {
    const patched = await send('PATCH', `/api/v1/media/${first.id}`, {
      title: 'Alpha title', caption: 'Sunset over the harbour', description: 'Long description',
    });
    expect(patched.status).toBe(200);
    expect(patched.json.data.asset).toMatchObject({ title: 'Alpha title', caption: 'Sunset over the harbour', description: 'Long description' });
    const byCaption = await send('GET', '/api/v1/media?search=harbour');
    expect(byCaption.json.data.items.map((i) => i.id)).toEqual([first.id]);
    const literal = await send('GET', `/api/v1/media?search=${encodeURIComponent('100%')}`);
    expect(literal.json.data.items.map((i) => i.id)).toEqual([other.id]);
    // Clearing a field stores null, not an empty string.
    const cleared = await send('PATCH', `/api/v1/media/${first.id}`, { description: '  ' });
    expect(cleared.json.data.asset.description).toBeNull();
    expect(cleared.json.data.asset.caption).toBe('Sunset over the harbour');
  });

  it('reports usage and filters unused / duplicate files', async () => {
    const sql = sqlFor(getDatabase(process.env.DATABASE_PATH!));
    await sql.run('INSERT INTO site_settings (key, value, is_public) VALUES (?, ?, 0)', ['logo_media_test', first.url]);
    const usage = await send('GET', `/api/v1/media/${first.id}/usage`);
    expect(usage.status).toBe(200);
    expect(usage.json.data.inUse).toBe(true);
    expect(usage.json.data.referrers).toEqual([{ kind: 'setting', id: 'logo_media_test', label: 'logo_media_test' }]);
    expect((await send('GET', '/api/v1/media/nope/usage')).status).toBe(404);

    const unused = await send('GET', '/api/v1/media?unused=1');
    const unusedIds = unused.json.data.items.map((i) => i.id);
    expect(unusedIds).not.toContain(first.id);
    expect(unusedIds).toContain(dupe.id);
    expect(unusedIds).toContain(other.id);

    const dupes = await send('GET', '/api/v1/media?duplicate=1');
    expect(dupes.json.data.items.map((i) => i.id).sort()).toEqual([first.id, dupe.id].sort());
    expect(dupes.json.data.items.find((i) => i.id === dupe.id).duplicateOf).toBe(first.id);
  });

  it('sorts the list and refuses unknown sort/type/date values', async () => {
    const byName = await send('GET', '/api/v1/media?sort=name');
    const names = byName.json.data.items.map((i) => i.originalName);
    expect(names).toEqual([...names].sort((a: string, b: string) => a.localeCompare(b)));
    const bySize = await send('GET', '/api/v1/media?sort=size');
    const sizes = bySize.json.data.items.map((i) => i.fileSize);
    expect(sizes).toEqual([...sizes].sort((a: number, b: number) => b - a));
    for (const q of ['sort=bogus', 'type=bogus!', 'from=not-a-date', 'to=2026-13-40', 'unused=maybe']) {
      const res = await send('GET', `/api/v1/media?${q}`);
      expect(res.status, q).toBe(400);
      expect(res.json.error.code).toBe('VALIDATION_ERROR');
    }
  });

  it('a media:read-only role can browse but not upload; older sites gain the permission', async () => {
    expect((await send('POST', '/api/v1/users/roles', { name: 'Media Reader', permissions: ['media:read'] })).status).toBe(201);
    expect((await send('POST', '/api/v1/users', {
      username: 'reader', email: 'reader@example.com', displayName: 'Reader', password: 'Password123!', roleId: 'media-reader',
    })).status).toBe(201);
    const login = await send('POST', '/api/v1/auth/login', { email: 'reader@example.com', password: 'Password123!' }, '');
    const reader = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    for (const path of ['/api/v1/media', '/api/v1/media/stats', '/api/v1/media/folders', `/api/v1/media/${first.id}/usage`]) {
      expect((await send('GET', path, undefined, reader)).status, path).toBe(200);
    }
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(firstBuf)], { type: 'image/png' }), 'nope.png');
    const up = await fetch(`${baseUrl}/api/v1/media/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: reader }, body: form });
    expect(up.status).toBe(403);

    // Simulate a site installed before media:read existed.
    const sql = sqlFor(getDatabase(process.env.DATABASE_PATH!));
    await sql.run("DELETE FROM role_permissions WHERE permission_id = 'media:read'");
    await sql.run("DELETE FROM permissions WHERE id = 'media:read'");
    const { resetMediaPermissionCheck } = await import('../../src/server/services/media/media-permission.js');
    resetMediaPermissionCheck(getDatabase(process.env.DATABASE_PATH!));
    expect((await send('GET', '/api/v1/media')).status).toBe(200);
    expect((await sql.all("SELECT 1 AS x FROM permissions WHERE id = 'media:read'")).length).toBe(1);
    const grants = (await sql.all("SELECT role_id FROM role_permissions WHERE permission_id = 'media:read'")) as Array<{ role_id: string }>;
    expect(grants.map((g) => g.role_id).sort()).toEqual(expect.arrayContaining(['admin', 'author', 'contributor', 'editor', 'super-admin']));
  });

  it('replace keeps the id, folder and words, and swaps the picture', async () => {
    const folder = (await send('POST', '/api/v1/media/folders', { name: 'Keep' })).json.data.folder;
    await send('POST', '/api/v1/media/move', { ids: [other.id], folderId: folder.id });
    await send('PATCH', `/api/v1/media/${other.id}`, { altText: 'Keep this alt', caption: 'Keep this caption' });
    const res = await upload(await png(50, 80, 120), 'replacement.png', `/api/v1/media/${other.id}/replace`);
    expect(res.status).toBe(200);
    const asset = res.json.data.asset;
    expect(asset.id).toBe(other.id);
    expect(asset.width).toBe(50);
    expect(asset.height).toBe(80);
    expect(asset.folderId).toBe(folder.id);
    expect(asset.altText).toBe('Keep this alt');
    expect(asset.caption).toBe('Keep this caption');
    expect(asset.originalName).toBe('replacement.png');
    expect((await upload(firstBuf, 'x.png', '/api/v1/media/nope/replace')).status).toBe(404);
  });

  it('stats report unused, duplicate copies and quota; uploads over quota are refused', async () => {
    const stats = (await send('GET', '/api/v1/media/stats')).json.data;
    expect(stats.unused).toBe(2); // dupe + other; first is used by the setting
    expect(stats.duplicateCopies).toBe(1);
    expect(stats.quotaBytes).toBeNull();
    expect(stats.remainingBytes).toBeNull();

    const sql = sqlFor(getDatabase(process.env.DATABASE_PATH!));
    await sql.run('INSERT INTO site_settings (key, value, is_public) VALUES (?, ?, 0)', ['media_quota_mb', '0.000001']);
    const over = await upload(await png(30, 30, 77), 'over-quota.png');
    expect(over.status).toBe(413);
    expect(over.json.error.code).toBe('MEDIA_QUOTA_EXCEEDED');
    const capped = (await send('GET', '/api/v1/media/stats')).json.data;
    expect(capped.quotaBytes).toBe(1);
    expect(capped.remainingBytes).toBe(0);
    await sql.run("DELETE FROM site_settings WHERE key = 'media_quota_mb'");
  });

  it('bulk delete reports a result per file, keeping in-use files', async () => {
    const res = await send('POST', '/api/v1/media/bulk-delete', { ids: [first.id, dupe.id, 'missing-id'] });
    expect(res.status).toBe(200);
    expect(res.json.data.deleted).toBe(1);
    const byId = Object.fromEntries(res.json.data.results.map((r) => [r.id, r]));
    expect(byId[first.id].deleted).toBe(false);
    expect(byId[first.id].code).toBe('MEDIA_IN_USE');
    expect(byId[first.id].referrers.length).toBeGreaterThan(0);
    expect(byId[dupe.id].deleted).toBe(true);
    expect(byId['missing-id']).toMatchObject({ deleted: false, code: 'MEDIA_NOT_FOUND' });
  });
});
