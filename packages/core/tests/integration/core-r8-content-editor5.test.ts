import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;

describe('manual order (menu_order) for posts and terms (task 61)', () => {
  let dir: string; let server: Server; let base = ''; let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const send = async (method: string, path: string, body?: unknown, ck = cookie) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: base, ...(ck ? { Cookie: ck } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, json: (await res.json().catch(() => ({}))) as Json };
  };
  const makePost = async (slug: string, extra: Record<string, unknown> = {}) => {
    const r = await send('POST', '/api/v1/content/post', { title: slug, slug, status: 'published', contentBlocks: [], ...extra });
    expect(r.status).toBe(201);
    return r.json.data.post as Json;
  };
  const makeTerm = async (name: string, extra: Record<string, unknown> = {}) => {
    const r = await send('POST', '/api/v1/taxonomies/category/terms', { name, ...extra });
    expect(r.status).toBe(201);
    return r.json.data.term as Json;
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'mayo-r8-order-'));
    process.env.MAYO_SITE_DIR = dir;
    process.env.DATABASE_PATH = join(dir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const setup = await send('POST', '/api/v1/setup/install', {
      siteTitle: 'Order', adminUsername: 'admin', adminEmail: 'admin@example.com',
      adminPassword: 'SuperSecret123!', databaseType: 'sqlite',
    }, '');
    expect([200, 201]).toContain(setup.status);
    const login = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ email: 'admin@example.com', password: 'SuperSecret123!' }),
    });
    expect(login.status).toBe(200);
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  });
  afterAll(() => {
    server?.close(); closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR; else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = prev.db;
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('posts append in creation order, reorder renumbers, sort=menuOrder lists that order', async () => {
    const a = await makePost('ord-a');
    const b = await makePost('ord-b');
    const c = await makePost('ord-c', { menuOrder: 5 });
    expect(typeof a.menuOrder).toBe('number');
    expect(b.menuOrder).toBeGreaterThan(a.menuOrder);
    expect(c.menuOrder).toBe(5);

    const bad = await send('POST', '/api/v1/content/post/reorder', { ids: [a.id, a.id] });
    expect(bad.status).toBe(400);
    const foreign = await send('POST', '/api/v1/content/post/reorder', { ids: [a.id, 'no-such-id'] });
    expect(foreign.status).toBe(422);
    const anon = await send('POST', '/api/v1/content/post/reorder', { ids: [a.id] }, '');
    expect([401, 403]).toContain(anon.status);

    const ok = await send('POST', '/api/v1/content/post/reorder', { ids: [c.id, a.id, b.id] });
    expect(ok.status).toBe(200);
    expect(ok.json.data.items.map((i: Json) => i.id)).toEqual([c.id, a.id, b.id]);
    expect(ok.json.data.items.map((i: Json) => i.menuOrder)).toEqual([10, 20, 30]);

    const list = await send('GET', '/api/v1/content/post?status=published&sort=menuOrder&order=asc&limit=100');
    expect(list.status).toBe(200);
    const slugs = list.json.data.items.map((i: Json) => i.slug).filter((s: string) => s.startsWith('ord-'));
    expect(slugs).toEqual(['ord-c', 'ord-a', 'ord-b']);
    expect(list.json.data.items.find((i: Json) => i.slug === 'ord-c').menuOrder).toBe(10);

    const patch = await send('PATCH', `/api/v1/content/post/${b.id}`, { menuOrder: 1 });
    expect(patch.status).toBe(200);
    expect(patch.json.data.post.menuOrder).toBe(1);
    const badPatch = await send('PATCH', `/api/v1/content/post/${b.id}`, { menuOrder: 1.5 });
    expect(badPatch.status).toBe(400);
  });

  it('terms list in manual order within their parent group; reorder refuses another group', async () => {
    const parent = await makeTerm('Ord Parent');
    const x = await makeTerm('Ord X', { parentId: parent.id });
    const y = await makeTerm('Ord Y', { parentId: parent.id });
    const root = await makeTerm('Ord Root');
    expect(y.menuOrder).toBeGreaterThan(x.menuOrder);

    const wrongGroup = await send('POST', '/api/v1/taxonomies/category/terms/reorder', { ids: [x.id, root.id], parentId: parent.id });
    expect(wrongGroup.status).toBe(422);
    const ok = await send('POST', '/api/v1/taxonomies/category/terms/reorder', { ids: [y.id, x.id], parentId: parent.id });
    expect(ok.status).toBe(200);
    expect(ok.json.data.items.map((i: Json) => i.menuOrder)).toEqual([10, 20]);

    const list = await send('GET', '/api/v1/taxonomies/category/terms?limit=500');
    const kids = list.json.data.items.filter((i: Json) => i.parentId === parent.id);
    expect(kids.map((i: Json) => i.name)).toEqual(['Ord Y', 'Ord X']);

    const patch = await send('PATCH', `/api/v1/taxonomies/terms/${x.id}`, { menuOrder: 3 });
    expect(patch.status).toBe(200);
    expect(patch.json.data.term.menuOrder).toBe(3);
  });
});
