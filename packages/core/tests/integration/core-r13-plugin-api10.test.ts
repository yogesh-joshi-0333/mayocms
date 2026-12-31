import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

// Round 13 plugin/API10: plugin deletion validates before it destroys anything,
// signed-in plugin surfaces revalidate, webhook paging/DELETE input is strict.

vi.mock('node:dns/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:dns/promises')>();
  const lookup = (async (host: string, ...rest: unknown[]) =>
    host === 'example.com'
      ? [{ address: '93.184.216.34', family: 4 }]
      : (actual.lookup as (...a: unknown[]) => Promise<unknown>)(host, ...rest)) as unknown as typeof actual.lookup;
  return { ...actual, default: { ...actual, lookup }, lookup };
});

const CONTENT = {
  postTypes: [{ slug: 'course', singular: 'Course', plural: 'Courses', fields: [{ key: 'level', label: 'Level', type: 'text' }] }],
  taxonomies: [],
};

describe('core r13 plugin/api10', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookie, ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const install = (slug: string, manifest: Record<string, unknown>, code = 'module.exports = { register() {} };') => {
    const zip = new AdmZip();
    zip.addFile(`${slug}/plugin.json`, Buffer.from(JSON.stringify({ slug, name: slug, version: '1.0.0', entry: 'index.cjs', permissions: [], ...manifest })));
    zip.addFile(`${slug}/index.cjs`, Buffer.from(code));
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), `${slug}.zip`);
    return fetch(`${baseUrl}/api/v1/plugins/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form });
  };
  const listed = async () =>
    ((await (await send('GET', '/api/v1/plugins')).json()) as { data: { items: Array<{ slug: string; isBuiltin: boolean }> } }).data.items;
  const typeSlugs = async () =>
    ((await (await send('GET', '/api/v1/schema/post-types')).json()) as { data: { items: Array<{ slug: string }> } }).data.items.map((t) => t.slug);

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r13-plugin-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', { siteTitle: 'R13', adminUsername: 'admin', adminEmail: 'a@r13.test', adminPassword: 'Password123' });
    const login = await send('POST', '/api/v1/auth/login', { email: 'a@r13.test', password: 'Password123' });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    expect(cookie).not.toBe('');
  });

  afterAll(async () => {
    closeDatabase();
    await new Promise<void>((r) => server.close(() => r()));
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('signed-in plugin surfaces: ?plugin= filter, ETag/304 and private revalidation', async () => {
    const perms = ['shortcodes', 'admin:notices'];
    const code = `module.exports = {
      register(ctx) { ctx.shortcodes.add('surface-box', () => '<p>box</p>'); },
      async activate(ctx) { await ctx.admin.notice('hello', { text: 'Surface hello', capability: 'user' }); },
    };`;
    expect(
      (
        await install(
          'surface',
          {
            permissions: perms,
            blocks: [{ name: 'box', label: 'Box', shortcode: 'surface-box' }],
            admin: {
              menu: [{ id: 'surface', label: 'Surface', page: 'home' }],
              pages: { home: { title: 'Surface home', components: [{ type: 'markdown', text: 'Hi' }] } },
            },
          },
          code
        )
      ).status
    ).toBe(201);
    expect((await send('POST', '/api/v1/plugins/surface/toggle', { grantedPermissions: perms })).status).toBe(200);

    for (const path of ['/api/v1/plugins/blocks', '/api/v1/plugins/notices', '/api/v1/plugins/admin-pages']) {
      const res = await send('GET', `${path}?plugin=surface`);
      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toContain('private');
      expect(res.headers.get('cache-control')).toContain('no-cache');
      const etag = res.headers.get('etag');
      expect(etag).toBeTruthy();
      await res.json();
      const again = await send('GET', `${path}?plugin=surface`, undefined, { 'If-None-Match': etag! });
      expect(again.status).toBe(304);
      // A filter for another plugin is an empty answer, not an error.
      const other = (await (await send('GET', `${path}?plugin=other-plugin`)).json()) as { data: { items?: unknown[]; menus?: unknown[]; pages?: Record<string, unknown> } };
      expect(other.data.items ?? other.data.menus).toEqual([]);
      if (other.data.pages) expect(other.data.pages).toEqual({});
      // Bad filter values and unknown query keys are refused, not ignored.
      expect((await send('GET', `${path}?plugin=Bad_Slug!`)).status).toBe(400);
      expect((await send('GET', `${path}?plugin=surface&plugin=surface`)).status).toBe(400);
      expect((await send('GET', `${path}?bogus=1`)).status).toBe(400);
    }
    const blocks = (await (await send('GET', '/api/v1/plugins/blocks?plugin=surface')).json()) as { data: { items: Array<{ plugin: string }> } };
    expect(blocks.data.items.map((b) => b.plugin)).toEqual(['surface']);
    const notices = (await (await send('GET', '/api/v1/plugins/notices?plugin=surface')).json()) as { data: { items: Array<{ plugin: string; text: string }> } };
    expect(notices.data.items).toMatchObject([{ plugin: 'surface', text: 'Surface hello' }]);
  });

  it('webhooks: strict page/limit and DELETE refuses a body or query', async () => {
    const created = await send('POST', '/api/v1/webhooks', { name: 'Hook', url: 'https://example.com/hook', events: ['save_post'] });
    expect(created.status).toBe(201);
    const id = ((await created.json()) as { data: { webhook: { id: string } } }).data.webhook.id;

    for (const bad of ['page=0', 'page=-1', 'page=1.5', 'page=abc', 'limit=0', 'limit=-5', 'limit=501', 'limit=2.5', 'page=1&page=2']) {
      const res = await send('GET', `/api/v1/webhooks?${bad}`);
      expect(res.status, bad).toBe(400);
      expect(((await res.json()) as { error: { code: string; details?: unknown[] } }).error.code).toBe('VALIDATION_ERROR');
    }
    expect((await send('GET', '/api/v1/webhooks?page=1&limit=500')).status).toBe(200);
    for (const bad of ['page=0', 'limit=201', 'limit=abc', 'status=pending&status=failed']) {
      expect((await send('GET', `/api/v1/webhooks/${id}/deliveries?${bad}`)).status, bad).toBe(400);
    }
    expect((await send('GET', `/api/v1/webhooks/${id}/deliveries?page=1&limit=200&status=pending`)).status).toBe(200);

    expect((await send('DELETE', `/api/v1/webhooks/${id}`, { force: true })).status).toBe(400);
    expect((await send('DELETE', `/api/v1/webhooks/${id}?force=true`)).status).toBe(400);
    expect((await send('GET', '/api/v1/webhooks')).status).toBe(200);
    const still = (await (await send('GET', '/api/v1/webhooks')).json()) as { data: { items: Array<{ id: string }> } };
    expect(still.data.items.map((w) => w.id)).toContain(id);
    expect((await send('DELETE', `/api/v1/webhooks/${id}`)).status).toBe(200);

    // Same no-input rule for a job delete: refused before the 404 lookup.
    expect((await send('DELETE', '/api/v1/tools/jobs/nope', { force: true })).status).toBe(400);
    expect((await send('DELETE', '/api/v1/tools/jobs/nope?force=true')).status).toBe(400);
    expect((await send('DELETE', '/api/v1/tools/jobs/nope')).status).toBe(404);
  });

  it('plugin delete: strict deleteData, and nothing is destroyed for a refused delete', async () => {
    expect((await install('keeper13', { permissions: ['content:types'], content: CONTENT })).status).toBe(201);
    expect((await send('POST', '/api/v1/plugins/keeper13/toggle', { grantedPermissions: ['content:types'] })).status).toBe(200);
    expect(await typeSlugs()).toContain('course');

    for (const bad of ['?deleteData=yes', '?deleteData=1', '?deleteData=TRUE', '?deleteData=true&deleteData=false', '?bogus=1']) {
      const res = await send('DELETE', `/api/v1/plugins/keeper13${bad}`);
      expect(res.status, bad).toBe(400);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('VALIDATION_ERROR');
    }
    expect((await send('DELETE', '/api/v1/plugins/keeper13', { deleteData: true })).status).toBe(400);
    expect((await listed()).map((p) => p.slug)).toContain('keeper13');
    expect(await typeSlugs()).toContain('course');

    // A normal delete that keeps the data, and says so in the answer.
    const del = await send('DELETE', '/api/v1/plugins/keeper13?deleteData=false');
    expect(del.status).toBe(200);
    const body = (await del.json()) as { data: { deletedSlug: string; uninstallPolicy: string; dataDeleted: boolean; keptData?: unknown } };
    expect(body.data).toMatchObject({ deletedSlug: 'keeper13', uninstallPolicy: 'ask', dataDeleted: false });
    expect(body.data.keptData).toBeDefined();
    expect(await typeSlugs()).toContain('course');

    // Deleting the now-missing plugin again must not destroy the kept data.
    const again = await send('DELETE', '/api/v1/plugins/keeper13?deleteData=true');
    expect(again.status).toBe(404);
    expect(((await again.json()) as { error: { code: string } }).error.code).toBe('PLUGIN_NOT_FOUND');
    expect(await typeSlugs()).toContain('course');

    const missing = await send('DELETE', '/api/v1/plugins/never-existed?deleteData=true');
    expect(missing.status).toBe(404);
    expect((await send('DELETE', '/api/v1/plugins/Bad_Slug!?deleteData=true')).status).toBe(400);
  });

  it('plugin delete: a built-in plugin is refused before anything is touched', async () => {
    const builtin = (await listed()).find((p) => p.isBuiltin);
    expect(builtin).toBeDefined();
    const res = await send('DELETE', `/api/v1/plugins/${builtin!.slug}?deleteData=true`);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('CANNOT_DELETE_PLUGIN');
    expect((await listed()).map((p) => p.slug)).toContain(builtin!.slug);
  });
});
