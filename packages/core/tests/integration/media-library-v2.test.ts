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
import { eq } from 'drizzle-orm';
import { closeDatabase, getDatabase, schemaFor } from '../../src/server/db/client.js';
import { execRun } from '../../src/server/db/async-adapter.js';
import { sqlFor } from '../../src/server/services/schema/model-service.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

// Tasks 63/64/66: media usage, unused/duplicate filters, caption/title/description,
// checksum duplicate detection, replace-file, quota, media:read, list validation/sort,
// bulk-delete per-item results.
interface Asset {
  id: string; url: string; originalName: string; mimeType: string; fileSize: number; width: number; height: number;
  altText: string | null; folderId: string | null; title: string | null; caption: string | null;
  description: string | null; checksum: string | null; duplicateOf: string | null;
  variants: { thumbnail?: string; medium?: string; large?: string; original?: string };
}
interface ApiJson {
  data: Asset & {
    asset: Asset; items: Asset[]; folder: { id: string }; inUse: boolean;
    referrers: Array<{ kind: string; id: string; label: string }>;
    unused: number; duplicateCopies: number; quotaBytes: number | null; remainingBytes: number | null;
    deleted: number; results: Array<{ id: string; deleted: boolean; code?: string; referrers?: unknown[] }>;
    total: number; post: { id: string };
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
  const upload = async (buf: Buffer, name: string, path = '/api/v1/media/upload', type = 'image/png') => {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(buf)], { type }), name);
    const res = await fetch(`${baseUrl}${path}`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form });
    return { status: res.status, json: (await res.json().catch(() => ({}))) as ApiJson };
  };
  const fetchBytes = async (path: string) => {
    const res = await fetch(`${baseUrl}${path}`);
    return { status: res.status, bytes: Buffer.from(await res.arrayBuffer()) };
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
    // Through the query builder so the reserved column name and the boolean are right on every engine.
    const { db } = getDatabase(process.env.DATABASE_PATH!);
    const { siteSettings } = schemaFor(db);
    await execRun(db.insert(siteSettings).values({ key: 'logo_media_test', value: first.url, isPublic: false }));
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
    // A repeated sort or an order= is refused with details, not answered newest first.
    for (const q of ['sort=name&sort=size', 'order=asc', 'sort=name&order=desc']) {
      const res = await send('GET', `/api/v1/media?${q}`);
      expect(res.status, q).toBe(422);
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

    const { db } = getDatabase(process.env.DATABASE_PATH!);
    const { siteSettings } = schemaFor(db);
    await execRun(db.insert(siteSettings).values({ key: 'media_quota_mb', value: '0.000001', isPublic: false }));
    const over = await upload(await png(30, 30, 77), 'over-quota.png');
    expect(over.status).toBe(413);
    expect(over.json.error.code).toBe('MEDIA_QUOTA_EXCEEDED');
    const capped = (await send('GET', '/api/v1/media/stats')).json.data;
    expect(capped.quotaBytes).toBe(1);
    expect(capped.remainingBytes).toBe(0);
    await execRun(db.delete(siteSettings).where(eq(siteSettings.key, 'media_quota_mb')));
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

  it('replace keeps every existing address working with the new bytes, and usage/delete still see the embed', async () => {
    const asset = (await upload(await png(120, 90, 210), 'embed.png')).json.data;
    const addresses = [asset.url, asset.variants.thumbnail!, asset.variants.medium!, asset.variants.large!, asset.variants.original!];
    const before = new Map<string, Buffer>();
    for (const address of addresses) {
      const got = await fetchBytes(address);
      expect(got.status, address).toBe(200);
      before.set(address, got.bytes);
    }
    const post = await send('POST', '/api/v1/content/post', {
      title: 'Embeds the picture', status: 'published',
      contentBlocks: [
        { type: 'image', attrs: { src: asset.url, alt: 'main' } },
        { type: 'image', attrs: { src: asset.variants.large, alt: 'large' } },
      ],
    });
    expect(post.status).toBe(201);
    const postId = post.json.data.post.id;
    const totalBefore = (await send('GET', '/api/v1/media/stats')).json.data.total;

    const replacement = await png(60, 40, 30);
    const res = await upload(replacement, 'embed-new.png', `/api/v1/media/${asset.id}/replace`);
    expect(res.status).toBe(200);
    const replaced = res.json.data.asset;
    expect(replaced.id).toBe(asset.id);
    expect(replaced.url).toBe(asset.url);
    expect(replaced.variants.thumbnail).toBe(asset.variants.thumbnail);
    expect(replaced.variants.medium).toBe(asset.variants.medium);
    expect(replaced.variants.large).toBe(asset.variants.large);
    expect(replaced.variants.original).toBe(asset.variants.original);
    expect(replaced.width).toBe(60);
    expect(replaced.height).toBe(40);
    expect(replaced.checksum).toBe(createHash('sha256').update(replacement).digest('hex'));
    // No second library row for the replacement.
    expect((await send('GET', '/api/v1/media/stats')).json.data.total).toBe(totalBefore);

    for (const address of addresses) {
      const got = await fetchBytes(address);
      expect(got.status, address).toBe(200);
      expect(got.bytes.equals(before.get(address)!), address).toBe(false);
    }
    const main = await fetchBytes(asset.url);
    expect(main.bytes.length).toBe(replaced.fileSize);
    expect((await sharp(main.bytes).metadata()).width).toBe(60);

    const usage = await send('GET', `/api/v1/media/${asset.id}/usage`);
    expect(usage.json.data.inUse).toBe(true);
    expect(usage.json.data.referrers).toContainEqual({ kind: 'post', id: postId, label: 'Embeds the picture' });
    const blocked = await send('DELETE', `/api/v1/media/${asset.id}`);
    expect(blocked.status).toBe(409);
    expect(blocked.json.error.code).toBe('MEDIA_IN_USE');
  });

  it('replace with a different kind of file is refused and leaves the old file untouched', async () => {
    const pdf = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');
    const doc = (await upload(pdf, 'report.pdf', '/api/v1/media/upload', 'application/pdf')).json.data;
    expect(doc.url).toMatch(/\.pdf$/);

    const asImage = await upload(await png(40, 40, 90), 'report.png', `/api/v1/media/${doc.id}/replace`);
    expect(asImage.status).toBe(415);
    expect(asImage.json.error.code).toBe('MEDIA_REPLACE_TYPE_MISMATCH');
    const stillDoc = await fetchBytes(doc.url);
    expect(stillDoc.status).toBe(200);
    expect(stillDoc.bytes.equals(pdf)).toBe(true);

    const picture = (await upload(await png(40, 40, 91), 'picture.png')).json.data;
    const asPdf = await upload(pdf, 'picture.pdf', `/api/v1/media/${picture.id}/replace`, 'application/pdf');
    expect(asPdf.status).toBe(415);
    expect(asPdf.json.error.code).toBe('MEDIA_REPLACE_TYPE_MISMATCH');
    expect((await fetchBytes(picture.url)).status).toBe(200);

    // Same kind still replaces in place: a PDF for a PDF keeps its address.
    const pdfV2 = Buffer.from('%PDF-1.4\n% second version, a little longer\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');
    const swapped = await upload(pdfV2, 'report-v2.pdf', `/api/v1/media/${doc.id}/replace`, 'application/pdf');
    expect(swapped.status).toBe(200);
    expect(swapped.json.data.asset.id).toBe(doc.id);
    expect(swapped.json.data.asset.url).toBe(doc.url);
    expect(swapped.json.data.asset.fileSize).toBe(pdfV2.length);
    expect((await fetchBytes(doc.url)).bytes.equals(pdfV2)).toBe(true);
  });

  it('replace with another image format keeps the main and variant addresses; only the original follows the new format', async () => {
    const asset = (await upload(await png(80, 60, 150), 'format.png')).json.data;
    const jpeg = await sharp({ create: { width: 50, height: 50, channels: 3, background: { r: 20, g: 160, b: 60 } } }).jpeg().toBuffer();
    const res = await upload(jpeg, 'format.jpg', `/api/v1/media/${asset.id}/replace`, 'image/jpeg');
    expect(res.status).toBe(200);
    const replaced = res.json.data.asset;
    expect(replaced.url).toBe(asset.url);
    expect(replaced.variants.thumbnail).toBe(asset.variants.thumbnail);
    expect(replaced.variants.medium).toBe(asset.variants.medium);
    expect(replaced.variants.large).toBe(asset.variants.large);
    expect(replaced.variants.original).toContain(asset.id);
    expect(replaced.variants.original).toMatch(/-original\.jpg$/);
    for (const address of [asset.url, asset.variants.thumbnail!, asset.variants.medium!, asset.variants.large!, replaced.variants.original!]) {
      expect((await fetchBytes(address)).status, address).toBe(200);
    }
    expect((await sharp((await fetchBytes(asset.url)).bytes).metadata()).width).toBe(50);
  });

  it('usage and delete protection recognise a file whose stored name differs from its id (replaced before the fix)', async () => {
    const asset = (await upload(await png(30, 30, 44), 'legacy.png')).json.data;
    // Simulate a row replaced by the old code: files renamed to a fresh id, embeds use that name.
    const alias = '123e4567-e89b-42d3-a456-426614174000';
    const dir = asset.url.replace(/^\/uploads\//, '').split('/').slice(0, 2).join('/');
    const sql = sqlFor(getDatabase(process.env.DATABASE_PATH!));
    await sql.run('UPDATE media_assets SET file_name = ?, variants_json = ? WHERE id = ?', [
      `${dir}/${alias}.webp`,
      JSON.stringify({ thumbnail: `/uploads/${dir}/${alias}-thumb.webp`, medium: `/uploads/${dir}/${alias}-med.webp`, large: `/uploads/${dir}/${alias}-large.webp`, original: `/uploads/${dir}/${alias}-original.png` }),
      asset.id,
    ]);
    const post = await send('POST', '/api/v1/content/post', {
      title: 'Embeds the renamed file', status: 'published',
      contentBlocks: [{ type: 'image', attrs: { src: `/uploads/${dir}/${alias}.webp`, alt: 'renamed' } }],
    });
    expect(post.status).toBe(201);

    const usage = await send('GET', `/api/v1/media/${asset.id}/usage`);
    expect(usage.json.data.inUse).toBe(true);
    expect(usage.json.data.referrers).toContainEqual({ kind: 'post', id: post.json.data.post.id, label: 'Embeds the renamed file' });
    expect((await send('DELETE', `/api/v1/media/${asset.id}`)).status).toBe(409);
    const unusedIds = (await send('GET', '/api/v1/media?unused=1&limit=100')).json.data.items.map((i) => i.id);
    expect(unusedIds).not.toContain(asset.id);
  });
});
