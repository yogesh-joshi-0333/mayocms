import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import pino from 'pino';
import sharp from 'sharp';
import { eq } from 'drizzle-orm';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase, schemaFor } from '../../src/server/db/client.js';
import { execAll, execRun } from '../../src/server/db/async-adapter.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { cropMediaAsset, transformMediaAsset, MediaError } from '../../src/server/services/media/media-service.js';

// AG17 media core leftovers (tasks 63/64): usage tracking, safe-delete 409,
// trash, replace neighbours, duplicate detection, quota fields.
describe('ag17 media leftovers (63/64)', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  let adminId = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const db = () => getDatabase(process.env.DATABASE_PATH!).db;

  const send = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, json: (await res.json().catch(() => ({}))) as any };
  };
  const png = (r: number) =>
    sharp({ create: { width: 40, height: 40, channels: 3, background: { r, g: 40, b: 90 } } }).png().toBuffer();
  const upload = async (buf: Buffer, name: string, folderId?: string) => {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(buf)], { type: 'image/png' }), name);
    if (folderId) form.append('folderId', folderId);
    const res = await fetch(`${baseUrl}/api/v1/media/upload`, {
      method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form,
    });
    return { status: res.status, json: (await res.json().catch(() => ({}))) as any };
  };
  const insertAsset = async (over: Record<string, unknown> = {}) => {
    const { mediaAssets } = schemaFor(db());
    const id = randomUUID();
    await execRun(db().insert(mediaAssets).values({
      id, fileName: `2027/01/${id}.webp`, originalName: 'seed.png', mimeType: 'image/webp',
      fileSize: 1000, width: 10, height: 10, altText: 'seed', variantsJson: '{}',
      uploadedBy: adminId, folderId: null, deletedAt: null,
      createdAt: new Date().toISOString(), ...over,
    } as never));
    return id;
  };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-ag17-media-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    server = (await createApp({ logger: pino({ level: 'silent' }) })).listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ siteTitle: 'AG17', adminUsername: 'owner', adminEmail: 'owner@ag17.test', adminPassword: 'SuperSecret123!' }),
    });
    const login = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ email: 'owner@ag17.test', password: 'SuperSecret123!' }),
    });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    const { users } = schemaFor(db());
    adminId = (await execAll(db().select({ id: users.id }).from(users)))[0]!.id;
  });
  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    for (const [k, v] of [['MAYO_SITE_DIR', prev.site], ['DATABASE_PATH', prev.db]] as const) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('63: an uppercase file address in content still counts as use and blocks trash with 409', async () => {
    const asset = (await upload(await png(200), 'upper.png')).json.data;
    const post = await send('POST', '/api/v1/content/post', {
      title: 'Upper embed', status: 'published',
      contentBlocks: [{ type: 'image', attrs: { src: asset.url.toUpperCase(), alt: 'x' } }],
    });
    expect(post.status).toBe(201);
    const usage = await send('GET', `/api/v1/media/${asset.id}/usage`);
    expect(usage.json.data.inUse).toBe(true);
    expect(usage.json.data.referrers.map((r: any) => r.kind)).toContain('post');
    const del = await send('DELETE', `/api/v1/media/${asset.id}`);
    expect(del.status).toBe(409);
    expect(del.json.error.code).toBe('MEDIA_IN_USE');
  });

  it('63: excerpt, comment and earlier-version references count as use', async () => {
    const { posts, comments, postRevisions } = schemaFor(db());
    const mkPost = async (title: string, over: Record<string, unknown> = {}) => {
      const id = randomUUID();
      await execRun(db().insert(posts).values({
        id, postTypeSlug: 'post', title, slug: `p-${id.slice(0, 8)}`, excerpt: null,
        contentBlocks: '[]', featuredImageId: null, authorId: adminId, status: 'published',
        visibility: 'public', isSticky: false, menuOrder: 0,
        createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), ...over,
      } as never));
      return id;
    };

    const byExcerpt = await insertAsset();
    await mkPost('Excerpt post', { excerpt: `see /uploads/2027/01/${byExcerpt}.webp here` });
    expect((await send('GET', `/api/v1/media/${byExcerpt}/usage`)).json.data.inUse).toBe(true);

    const byComment = await insertAsset();
    const host = await mkPost('Comment host');
    await execRun(db().insert(comments).values({
      id: randomUUID(), postId: host, authorName: 'Reader', authorEmail: 'r@example.com',
      userId: null, content: `nice /uploads/2027/01/${byComment}.webp`, status: 'approved',
      parentId: null, ipAddress: null, createdAt: new Date().toISOString(),
    } as never));
    const commentUsage = await send('GET', `/api/v1/media/${byComment}/usage`);
    expect(commentUsage.json.data.inUse).toBe(true);
    expect(commentUsage.json.data.referrers[0].label).toContain('Comment host');

    const byRevision = await insertAsset();
    const revised = await mkPost('Revised post');
    await execRun(db().insert(postRevisions).values({
      id: randomUUID(), postId: revised, authorId: adminId, title: 'Revised post',
      contentBlocks: JSON.stringify([{ type: 'image', attrs: { src: `/uploads/2027/01/${byRevision}.webp` } }]),
      createdAt: new Date().toISOString(),
    } as never));
    expect((await send('GET', `/api/v1/media/${byRevision}/usage`)).json.data.inUse).toBe(true);
    // Unused filter agrees (full index rebuild path).
    const unused = await send('GET', '/api/v1/media?unused=1&limit=100');
    const unusedIds = unused.json.data.items.map((i: any) => i.id);
    expect(unusedIds).not.toContain(byExcerpt);
    expect(unusedIds).not.toContain(byComment);
    expect(unusedIds).not.toContain(byRevision);
  });

  it('63: duplicate filter sees copies outside the current folder filter; trashed copies point at the original', async () => {
    const buf = await png(90);
    const folder = (await send('POST', '/api/v1/media/folders', { name: 'Dupes' })).json.data.folder;
    const original = (await upload(buf, 'dupe-a.png')).json.data;
    const copy = (await upload(buf, 'dupe-b.png', folder.id)).json.data;
    expect(copy.duplicateOf).toBe(original.id);
    const inFolder = await send('GET', `/api/v1/media?duplicate=1&folder=${folder.id}`);
    expect(inFolder.json.data.items.map((i: any) => i.id)).toContain(copy.id);

    await send('DELETE', `/api/v1/media/${original.id}?force=1`);
    await send('DELETE', `/api/v1/media/${copy.id}?force=1`);
    const trash = await send('GET', '/api/v1/media?trashed=1&limit=100');
    const trashedCopy = trash.json.data.items.find((i: any) => i.id === copy.id);
    expect(trashedCopy.duplicateOf).toBe(original.id);
    const trashDupes = await send('GET', '/api/v1/media?trashed=1&duplicate=1&limit=100');
    expect(trashDupes.json.data.items.map((i: any) => i.id)).toEqual(expect.arrayContaining([original.id, copy.id]));
  });

  it('64: stats remainingBytes counts trashed bytes and damaged variants do not crash stats', async () => {
    const { siteSettings } = schemaFor(db());
    await insertAsset({ fileSize: 400_000, deletedAt: new Date().toISOString(), variantsJson: '{damaged' });
    await execRun(db().insert(siteSettings).values({ key: 'media_quota_mb', value: '1', isPublic: false }));
    try {
      const stats = (await send('GET', '/api/v1/media/stats')).json.data;
      expect(stats.quotaBytes).toBe(1024 * 1024);
      expect(stats.trashedBytes).toBeGreaterThanOrEqual(400_000);
      // Remaining must leave room for the trashed bytes the quota check counts.
      expect(stats.remainingBytes).toBeLessThanOrEqual(1024 * 1024 - 400_000);
      const over = await upload(await png(30), 'over.png');
      if (over.status === 413) {
        expect(over.json.error.details.remainingBytes).toBe(stats.remainingBytes);
        expect(over.json.error.details.incomingBytes).toBeGreaterThan(0);
      }
    } finally {
      await execRun(db().delete(siteSettings).where(eq(siteSettings.key, 'media_quota_mb')));
    }
  });

  it('63: bulk trash/restore count a repeated id once', async () => {
    const id = await insertAsset();
    const trashed = await send('POST', '/api/v1/media/bulk-delete', { ids: [id, id] });
    expect(trashed.json.data.deleted).toBe(1);
    expect(trashed.json.data.results).toHaveLength(1);
    const restored = await send('POST', '/api/v1/media/bulk-restore', { ids: [id, id] });
    expect(restored.json.data.restored).toBe(1);
    expect(restored.json.data.results).toHaveLength(1);
  });

  it('63: usage of a trashed file is hidden from readers who cannot see the trash', async () => {
    const id = await insertAsset({ deletedAt: new Date().toISOString() });
    await send('POST', '/api/v1/users/roles', { name: 'AG17 Reader', permissions: ['media:read'] });
    await send('POST', '/api/v1/users', {
      username: 'ag17reader', email: 'ag17reader@example.com', displayName: 'Reader',
      password: 'Password123!', roleId: 'ag17-reader',
    });
    const login = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ email: 'ag17reader@example.com', password: 'Password123!' }),
    });
    const reader = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    const res = await fetch(`${baseUrl}/api/v1/media/${id}/usage`, { headers: { Cookie: reader } });
    expect(res.status).toBe(404);
    // The owner who can purge still sees it.
    expect((await send('GET', `/api/v1/media/${id}/usage`)).status).toBe(200);
  });

  it('63: crop/transform refuse another uploader\'s file when owner-scoped', async () => {
    const id = await insertAsset();
    const uploadsDir = join(siteDir, 'uploads');
    await expect(
      cropMediaAsset(db(), id, { x: 0, y: 0, width: 0.5, height: 0.5 }, adminId, uploadsDir, undefined, 'someone-else')
    ).rejects.toMatchObject({ code: 'MEDIA_FORBIDDEN', httpStatus: 403 });
    await expect(
      transformMediaAsset(db(), id, { rotate: 90 }, adminId, uploadsDir, undefined, 'someone-else')
    ).rejects.toBeInstanceOf(MediaError);
  });
});
