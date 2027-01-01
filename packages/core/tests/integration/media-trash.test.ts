import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import sharp from 'sharp';
import { createApp } from '../../src/server/app.js';
import { eq } from 'drizzle-orm';
import { closeDatabase, getDatabase, schemaFor } from '../../src/server/db/client.js';
import { execRun } from '../../src/server/db/async-adapter.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

// Task 63 leftover: media trash. Deleting moves a file to the trash
// (deleted_at set, bytes kept, hidden from the library); restore brings it
// back; permanent delete and the retention purge remove row and bytes.
interface Asset {
  id: string; url: string; originalName: string; deletedAt: string | null;
  variants: { thumbnail?: string };
}
interface ApiJson {
  data: Asset & {
    asset: Asset; items: Asset[]; total: number; trashed: number; restored: number;
    deleted: number; deletedId: string;
    results: Array<{ id: string; deleted: boolean; code?: string }>;
  };
  error: { code: string };
}

describe('media trash (63)', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const send = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, json: (await res.json().catch(() => ({}))) as ApiJson, headers: res.headers };
  };
  const png = (r: number) =>
    sharp({ create: { width: 40, height: 40, channels: 3, background: { r, g: 40, b: 90 } } }).png().toBuffer();
  const upload = async (r: number, name: string) => {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(await png(r))], { type: 'image/png' }), name);
    const res = await fetch(`${baseUrl}/api/v1/media/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form });
    return ((await res.json()) as ApiJson).data;
  };
  const listIds = async (query = '') =>
    (await send('GET', `/api/v1/media${query}`)).json.data.items.map((i) => i.id);

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-media-trash-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', {
      siteTitle: 'Media Trash', tagline: 't', adminUsername: 'admin', adminEmail: 'admin@example.com',
      adminPassword: 'SuperSecret123!', databaseType: 'sqlite', branding: { brandName: 'Mayo', primaryColor: '#2563eb' },
    });
    const login = await send('POST', '/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    expect(cookie).toBeTruthy();
  });

  afterAll(() => {
    server?.close();
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR; else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('delete trashes: hidden from list and stats, bytes kept, restore brings it back', async () => {
    const asset = await upload(200, 'trash-me.png');
    expect(asset.deletedAt).toBeNull();
    const totalBefore = (await send('GET', '/api/v1/media/stats')).json.data.total;

    const del = await send('DELETE', `/api/v1/media/${asset.id}`);
    expect(del.status).toBe(200);
    expect(del.json.data.deletedId).toBe(asset.id);

    expect(await listIds()).not.toContain(asset.id);
    const stats = (await send('GET', '/api/v1/media/stats')).json.data;
    expect(stats.total).toBe(totalBefore - 1);
    expect(stats.trashed).toBe(1);
    // Bytes stay: an embed that still names the file keeps working until purge.
    expect((await fetch(`${baseUrl}${asset.url}`)).status).toBe(200);

    const trash = await send('GET', '/api/v1/media?trashed=1');
    const row = trash.json.data.items.find((i) => i.id === asset.id);
    expect(row).toBeTruthy();
    expect(row!.deletedAt).toBeTruthy();
    expect((await send('GET', '/api/v1/media?trashed=maybe')).status).toBe(400);

    // Trashing again is a no-op and keeps the original deleted_at (retention clock).
    expect((await send('DELETE', `/api/v1/media/${asset.id}`)).status).toBe(200);
    const again = (await send('GET', '/api/v1/media?trashed=1')).json.data.items.find((i) => i.id === asset.id);
    expect(again!.deletedAt).toBe(row!.deletedAt);

    // A trashed file cannot be edited until restored.
    const patch = await send('PATCH', `/api/v1/media/${asset.id}`, { altText: 'nope' });
    expect(patch.status).toBe(409);
    expect(patch.json.error.code).toBe('MEDIA_TRASHED');

    const restored = await send('POST', `/api/v1/media/${asset.id}/restore`);
    expect(restored.status).toBe(200);
    expect(restored.json.data.asset.deletedAt).toBeNull();
    expect(await listIds()).toContain(asset.id);
    expect(await listIds('?trashed=1')).not.toContain(asset.id);
    // Restoring a live file is refused, restoring a missing one is 404.
    expect((await send('POST', `/api/v1/media/${asset.id}/restore`)).status).toBe(409);
    expect((await send('POST', '/api/v1/media/nope/restore')).status).toBe(404);
  });

  it('only people who can delete media can list the trash', async () => {
    const admin = cookie;
    const made = await send('POST', '/api/v1/users', { username: 'reader', email: 'reader@example.com', displayName: 'Reader', password: 'SuperSecret123!', roleId: 'contributor' });
    expect(made.status).toBe(201);
    try {
      cookie = '';
      const login = await send('POST', '/api/v1/auth/login', { email: 'reader@example.com', password: 'SuperSecret123!' });
      cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
      expect((await send('GET', '/api/v1/media')).status).toBe(200);
      expect((await send('GET', '/api/v1/media?trashed=1')).status).toBe(403);
      expect((await send('GET', '/api/v1/media?trashed=true')).status).toBe(403);
    } finally {
      cookie = admin;
    }
  });

  it('permanent delete only from the trash, then row and bytes are gone', async () => {
    const asset = await upload(120, 'purge-me.png');
    const early = await send('DELETE', `/api/v1/media/${asset.id}?permanent=1`);
    expect(early.status).toBe(409);
    expect(early.json.error.code).toBe('MEDIA_NOT_TRASHED');
    expect(await listIds()).toContain(asset.id);

    await send('DELETE', `/api/v1/media/${asset.id}`);
    const purge = await send('DELETE', `/api/v1/media/${asset.id}?permanent=1`);
    expect(purge.status).toBe(200);
    expect(await listIds('?trashed=1')).not.toContain(asset.id);
    expect((await fetch(`${baseUrl}${asset.url}`)).status).toBe(404);
    expect((await send('DELETE', `/api/v1/media/${asset.id}?permanent=1`)).status).toBe(404);
  });

  it('in-use files refuse trash and purge unless forced', async () => {
    const asset = await upload(60, 'in-use.png');
    const { db } = getDatabase(process.env.DATABASE_PATH!);
    const { siteSettings } = schemaFor(db);
    await execRun(db.insert(siteSettings).values({ key: 'logo_trash_test', value: asset.url, isPublic: false }));
    try {
      const refused = await send('DELETE', `/api/v1/media/${asset.id}`);
      expect(refused.status).toBe(409);
      expect(refused.json.error.code).toBe('MEDIA_IN_USE');
      expect(await listIds()).toContain(asset.id);

      expect((await send('DELETE', `/api/v1/media/${asset.id}?force=1`)).status).toBe(200);
      const purgeRefused = await send('DELETE', `/api/v1/media/${asset.id}?permanent=1`);
      expect(purgeRefused.status).toBe(409);
      expect(purgeRefused.json.error.code).toBe('MEDIA_IN_USE');
      expect((await send('DELETE', `/api/v1/media/${asset.id}?permanent=1&force=1`)).status).toBe(200);
      expect(await listIds('?trashed=1')).not.toContain(asset.id);
    } finally {
      await execRun(db.delete(siteSettings).where(eq(siteSettings.key, 'logo_trash_test')));
    }
  });

  it('bulk delete trashes and bulk restore returns, per-item results kept', async () => {
    const a = await upload(30, 'bulk-a.png');
    const b = await upload(31, 'bulk-b.png');
    const res = await send('POST', '/api/v1/media/bulk-delete', { ids: [a.id, b.id, 'missing-id'] });
    expect(res.status).toBe(200);
    expect(res.json.data.deleted).toBe(2);
    expect(res.json.data.trashed).toBe(2);
    const byId = Object.fromEntries(res.json.data.results.map((r) => [r.id, r]));
    expect(byId['missing-id']).toMatchObject({ deleted: false, code: 'MEDIA_NOT_FOUND' });
    expect(await listIds()).not.toContain(a.id);
    expect(await listIds('?trashed=1')).toContain(b.id);

    const back = await send('POST', '/api/v1/media/bulk-restore', { ids: [a.id, 'missing-id'] });
    expect(back.status).toBe(200);
    expect(back.json.data.restored).toBe(1);
    expect(await listIds()).toContain(a.id);

    const purge = await send('POST', '/api/v1/media/bulk-delete', { ids: [b.id], permanent: true });
    expect(purge.json.data.deleted).toBe(1);
    expect(await listIds('?trashed=1')).not.toContain(b.id);
  });

  it('retention purge removes expired trash, keeps fresh and in-use, 0 keeps forever', async () => {
    const { purgeExpiredMediaTrash } = await import('../../src/server/services/media/media-service.js');
    const { getUploadsDir } = await import('../../src/server/config/paths.js');
    const { db } = getDatabase(process.env.DATABASE_PATH!);
    const { mediaAssets, siteSettings } = schemaFor(db);

    const expired = await upload(90, 'expired.png');
    const fresh = await upload(91, 'fresh.png');
    const used = await upload(92, 'expired-used.png');
    await execRun(db.insert(siteSettings).values({ key: 'logo_purge_test', value: used.url, isPublic: false }));
    for (const asset of [expired, fresh, used]) {
      expect((await send('DELETE', `/api/v1/media/${asset.id}?force=1`)).status).toBe(200);
    }
    const longAgo = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000).toISOString();
    for (const asset of [expired, used]) {
      await execRun(db.update(mediaAssets).set({ deletedAt: longAgo }).where(eq(mediaAssets.id, asset.id)));
    }
    try {
      // Retention 0 = keep forever.
      expect(await purgeExpiredMediaTrash(db, getUploadsDir(), { retentionDays: 0 })).toBe(0);
      expect(await listIds('?trashed=1')).toContain(expired.id);

      const purged = await purgeExpiredMediaTrash(db, getUploadsDir(), { retentionDays: 30 });
      expect(purged).toBe(1); // expired only; fresh is inside retention, used is still referenced
      const trashIds = await listIds('?trashed=1');
      expect(trashIds).not.toContain(expired.id);
      expect(trashIds).toContain(fresh.id);
      expect(trashIds).toContain(used.id);
      expect(existsSync(join(getUploadsDir(), expired.url.replace('/uploads/', '')))).toBe(false);
      expect((await fetch(`${baseUrl}${fresh.url}`)).status).toBe(200);
    } finally {
      await execRun(db.delete(siteSettings).where(eq(siteSettings.key, 'logo_purge_test')));
    }
  });
});
