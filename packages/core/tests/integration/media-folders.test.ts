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

// Task 65: media folders (tree, move, delete keeps files) and AVIF uploads.
describe('media folders and AVIF', () => {
  let site: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const upload = async (buffer: Buffer, name: string, type: string, folderId?: string) => {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(buffer)], { type }), name);
    if (folderId) form.append('folderId', folderId);
    const res = await fetch(`${baseUrl}/api/v1/media/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form });
    expect(res.status).toBe(201);
    return ((await res.json()) as { data: { id: string; folderId: string | null; mimeType: string; variants?: { original?: string } } }).data;
  };
  /* eslint-disable @typescript-eslint/no-explicit-any */
  const api = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${baseUrl}/api/v1/media${path}`, { method, headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, json: (await res.json()) as { data: any; error?: any } };
  };
  const png = () => sharp({ create: { width: 20, height: 20, channels: 3, background: { r: 10, g: 120, b: 200 } } }).png().toBuffer();

  beforeAll(async () => {
    site = mkdtempSync(join(tmpdir(), 'mayo-folders-'));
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

  it('accepts an AVIF upload and turns it into WebP variants with an AVIF original', async () => {
    const avif = await sharp({ create: { width: 32, height: 24, channels: 3, background: { r: 200, g: 40, b: 40 } } }).avif().toBuffer();
    const asset = await upload(avif, 'photo.avif', 'image/avif');
    expect(asset.mimeType).toBe('image/webp');
    expect(asset.variants?.original).toMatch(/-original\.avif$/);
  });

  it('refuses a file named .avif that holds a PNG', async () => {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(await png())], { type: 'image/avif' }), 'fake.avif');
    const res = await fetch(`${baseUrl}/api/v1/media/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form });
    expect(res.status).toBe(415);
  });

  it('creates nested folders, refuses duplicates, cycles and bad names', async () => {
    const a = await api('POST', '/folders', { name: 'Holidays' });
    expect(a.status).toBe(201);
    const aId = a.json.data.folder.id as string;
    const b = await api('POST', '/folders', { name: '2026', parentId: aId });
    expect(b.status).toBe(201);
    const bId = b.json.data.folder.id as string;
    expect((await api('POST', '/folders', { name: 'holidays' })).status).toBe(409);
    expect((await api('POST', '/folders', { name: 'a/b' })).status).toBe(400);
    expect((await api('POST', '/folders', { name: 'x', parentId: 'nope' })).status).toBe(404);
    expect((await api('PATCH', `/folders/${aId}`, { parentId: bId })).json.error.code).toBe('FOLDER_CYCLE');
    expect((await api('PATCH', `/folders/${bId}`, { name: 'Summer' })).status).toBe(200);
    const list = await api('GET', '/folders');
    const names = (list.json.data.folders as Array<{ name: string; parentId: string | null }>).map((f) => `${f.name}:${f.parentId ?? '-'}`);
    expect(names).toContain(`Summer:${aId}`);
  });

  it('uploads into a folder, filters the library by folder, moves files and keeps them when a folder is deleted', async () => {
    const f = (await api('POST', '/folders', { name: 'Press' })).json.data.folder.id as string;
    const inside = await upload(await png(), 'in.png', 'image/png', f);
    expect(inside.folderId).toBe(f);
    const loose = await upload(await png(), 'out.png', 'image/png');
    expect(loose.folderId).toBeNull();

    const inFolder = (await api('GET', `?folder=${f}`)).json.data.items as Array<{ id: string }>;
    expect(inFolder.map((i) => i.id)).toEqual([inside.id]);
    const root = (await api('GET', '?folder=root&limit=100')).json.data.items as Array<{ id: string }>;
    expect(root.map((i) => i.id)).toContain(loose.id);
    expect(root.map((i) => i.id)).not.toContain(inside.id);

    expect((await api('POST', '/move', { ids: [loose.id], folderId: f })).json.data.moved).toBe(1);
    expect((await api('POST', '/move', { ids: [loose.id], folderId: 'missing' })).status).toBe(404);
    const counted = (await api('GET', '/folders')).json.data.folders as Array<{ id: string; fileCount: number }>;
    expect(counted.find((x) => x.id === f)?.fileCount).toBe(2);

    const del = await api('DELETE', `/folders/${f}`);
    expect(del.status).toBe(200);
    expect(del.json.data.movedFiles).toBe(2);
    const after = (await api('GET', '?folder=root&limit=100')).json.data.items as Array<{ id: string }>;
    expect(after.map((i) => i.id)).toEqual(expect.arrayContaining([inside.id, loose.id]));
  });

  it('refuses an upload into a folder that does not exist', async () => {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(await png())], { type: 'image/png' }), 'z.png');
    form.append('folderId', 'ghost');
    const res = await fetch(`${baseUrl}/api/v1/media/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form });
    expect(res.status).toBe(404);
  });

  it('a decorative picture has empty alt text and is not listed as missing alt text', async () => {
    const a = await upload(await png(), 'deco.png', 'image/png');
    const missing = async () => ((await api('GET', '?missingAlt=1&limit=100')).json.data.items as Array<{ id: string }>).map((i) => i.id);
    expect(await missing()).toContain(a.id);
    const patched = await api('PATCH', `/${a.id}`, { decorative: true });
    expect(patched.status).toBe(200);
    expect(patched.json.data.asset.decorative).toBe(true);
    expect(patched.json.data.asset.altText).toBe('');
    expect(await missing()).not.toContain(a.id);
    const stats = (await api('GET', '/stats')).json.data.missingAlt as number;
    await api('PATCH', `/${a.id}`, { decorative: false });
    expect(await missing()).toContain(a.id);
    expect(((await api('GET', '/stats')).json.data.missingAlt as number)).toBe(stats + 1);
  });
  it('keeps a Gujarati or Hindi file name as typed (U38)', async () => {
    const gu = await upload(await png(), 'બ્રેડ ફોટો.png', 'image/png');
    const hi = await upload(await png(), 'रोटी.png', 'image/png');
    const list = await api('GET', '?limit=100');
    const names = JSON.stringify(list.json.data);
    expect(names).toContain('બ્રેડ ફોટો.png');
    expect(names).toContain('रोटी.png');
    expect(gu.id).not.toBe(hi.id);
    const found = await api('GET', '?search=' + encodeURIComponent('બ્રેડ'));
    expect(JSON.stringify(found.json.data)).toContain('બ્રેડ ફોટો.png');
  });
});
