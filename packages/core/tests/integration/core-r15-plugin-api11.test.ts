import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { loadEnvConfig } from '../../src/server/config/env.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { publicRouteCache } from '../../src/server/services/cache/route-cache.js';
import { applyRevocations } from '../../src/server/services/marketplace/revocations.js';

// Marketplace installs, plugin uploads, rollbacks, deletes and revocations all
// switch a plugin off or replace its code. Its REST routes must stop answering
// (404, not a stale router's 503) and cached public pages must be dropped,
// exactly as toggling it off already does. The marketplace API itself refuses
// input it would otherwise silently ignore.

const SLUG = 'r15-plugin';
const CODE = `
module.exports = {
  register(ctx) {
    const r = ctx.createRouter();
    r.get('/hello', (_req, res) => res.json({ ok: true }));
    ctx.mountApiRouter('/', r);
  },
};`;

function pluginZip(version: string): Buffer {
  const zip = new AdmZip();
  zip.addFile(`${SLUG}/plugin.json`, Buffer.from(JSON.stringify({ slug: SLUG, name: 'R15 Plugin', version, entry: 'index.cjs', permissions: ['rest:register'] })));
  zip.addFile(`${SLUG}/index.cjs`, Buffer.from(CODE));
  return zip.toBuffer();
}

describe('core R15 plugin/API11: marketplace strictness and install lifecycle', () => {
  let appServer: Server;
  let registryServer: Server;
  let baseUrl: string;
  let registryUrl: string;
  let siteDir: string;
  let cookie: string;
  let catalogItems: Array<Record<string, unknown>> = [];
  let zipBuffer: Buffer = Buffer.alloc(0);
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH, mkt: process.env.MARKETPLACE_URL };

  const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookie, ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const upload = (version: string) => {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(pluginZip(version))], { type: 'application/zip' }), `${SLUG}.zip`);
    return fetch(`${baseUrl}/api/v1/plugins/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form });
  };
  const activate = () => send('POST', `/api/v1/plugins/${SLUG}/toggle`, { grantedPermissions: ['rest:register'] });
  const hello = () => fetch(`${baseUrl}/api/v1/${SLUG}/hello`);
  const primeCache = () => publicRouteCache.set('/r15-primed', { html: 'primed', statusCode: 200, contentType: 'text/html' });
  const cachePrimed = () => publicRouteCache.get('/r15-primed') !== null;
  const publish = (version: string) => {
    zipBuffer = pluginZip(version);
    catalogItems = [
      { slug: SLUG, kind: 'plugin', name: 'R15 Plugin', version, downloadUrl: `${registryUrl}/plugin.zip`, sha256: createHash('sha256').update(zipBuffer).digest('hex'), permissions: ['rest:register'] },
      { slug: 'r15-theme', kind: 'theme', name: 'R15 Theme', version: '1.0.0', downloadUrl: `${registryUrl}/theme.zip`, sha256: '0'.repeat(64), permissions: [] },
    ];
  };

  beforeAll(async () => {
    registryServer = createServer((req, res) => {
      if (req.url === '/catalog.json') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ items: catalogItems }));
        return;
      }
      if (req.url === '/plugin.zip') {
        res.writeHead(200, { 'Content-Type': 'application/zip' });
        res.end(zipBuffer);
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((resolve) => registryServer.listen(0, '127.0.0.1', () => resolve()));
    registryUrl = `http://127.0.0.1:${(registryServer.address() as AddressInfo).port}`;

    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r15-plugin-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    process.env.MARKETPLACE_URL = `${registryUrl}/catalog.json`;
    loadEnvConfig(true);
    resetLoginRateLimits();
    publicRouteCache.invalidateAll();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    appServer = createServer(app);
    await new Promise<void>((resolve) => appServer.listen(0, '127.0.0.1', () => resolve()));
    baseUrl = `http://127.0.0.1:${(appServer.address() as AddressInfo).port}`;

    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ siteTitle: 'R15', adminUsername: 'admin', adminEmail: 'admin@r15.test', adminPassword: 'Password123!' }),
    });
    const login = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@r15.test', password: 'Password123!' }),
    });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    expect(cookie).not.toBe('');
    expect((await upload('1.0.0')).status).toBe(201);
    expect((await activate()).status).toBe(200);
    expect((await hello()).status).toBe(200);
    publish('2.0.0');
  });

  afterAll(async () => {
    closeDatabase();
    resetLoginRateLimits();
    publicRouteCache.invalidateAll();
    await new Promise<void>((resolve) => appServer.close(() => resolve()));
    await new Promise<void>((resolve) => registryServer.close(() => resolve()));
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    if (prev.mkt === undefined) delete process.env.MARKETPLACE_URL;
    else process.env.MARKETPLACE_URL = prev.mkt;
    loadEnvConfig(true);
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it('catalogue and updates filter by kind, refuse bad queries, and revalidate privately', async () => {
    const themes = await send('GET', '/api/v1/marketplace/catalog?kind=theme');
    expect(themes.status).toBe(200);
    expect(themes.headers.get('cache-control')).toContain('private');
    expect(themes.headers.get('cache-control')).toContain('no-cache');
    const etag = themes.headers.get('etag');
    expect(etag).toBeTruthy();
    const body = (await themes.json()) as { data: { items: Array<{ slug: string; kind: string }> } };
    expect(body.data.items.map((i) => i.slug)).toEqual(['r15-theme']);

    const again = await send('GET', '/api/v1/marketplace/catalog?kind=theme', undefined, { 'If-None-Match': etag! });
    expect(again.status).toBe(304);

    for (const path of ['/api/v1/marketplace/catalog?kind=bogus', '/api/v1/marketplace/catalog?kind=plugin&kind=theme', '/api/v1/marketplace/catalog?search=x', '/api/v1/marketplace/updates?kind=all']) {
      const res = await send('GET', path);
      expect(res.status, path).toBe(400);
      const json = (await res.json()) as { error: { code: string; details?: unknown } };
      expect(json.error.code).toBe('VALIDATION_ERROR');
      expect(json.error.details).toBeTruthy();
    }

    const updates = await send('GET', '/api/v1/marketplace/updates?kind=plugin');
    expect(updates.status).toBe(200);
    expect(updates.headers.get('cache-control')).toContain('private');
    const upd = (await updates.json()) as { data: { items: Array<{ slug: string; updateAvailable: boolean }> } };
    expect(upd.data.items).toEqual([expect.objectContaining({ slug: SLUG, updateAvailable: true })]);
    const noThemes = await send('GET', '/api/v1/marketplace/updates?kind=theme');
    expect(((await noThemes.json()) as { data: { items: unknown[] } }).data.items).toEqual([]);
  });

  it('install and licence removal refuse input they would silently ignore', async () => {
    const typo = await send('POST', '/api/v1/marketplace/install', { slug: SLUG, kind: 'plugin', licenseKey: 'MAYO-XXXX' });
    expect(typo.status).toBe(400);
    const typoBody = (await typo.json()) as { error: { code: string; details?: Array<{ path: string }> } };
    expect(typoBody.error.code).toBe('VALIDATION_ERROR');
    expect(JSON.stringify(typoBody.error.details)).toContain('licenseKey');
    expect((await hello()).status).toBe(200);

    expect((await send('POST', '/api/v1/marketplace/install?force=1', { slug: SLUG, kind: 'plugin' })).status).toBe(400);
    expect((await hello()).status).toBe(200);

    expect((await send('DELETE', `/api/v1/marketplace/licences/plugin/${SLUG}?confirm=1`)).status).toBe(400);
    expect((await send('DELETE', `/api/v1/marketplace/licences/plugin/${SLUG}`, { confirm: true })).status).toBe(400);
  });

  it('a marketplace update unmounts the old routes and drops cached pages', async () => {
    primeCache();
    const res = await send('POST', '/api/v1/marketplace/install', { slug: SLUG, kind: 'plugin' });
    expect(res.status).toBe(201);
    expect(((await res.json()) as { data: { version: string } }).data.version).toBe('2.0.0');
    expect((await hello()).status).toBe(404);
    expect(cachePrimed()).toBe(false);
  });

  it('an upload, a rollback and a delete each drop cached pages and stop the routes', async () => {
    expect((await activate()).status).toBe(200);
    expect((await hello()).status).toBe(200);
    primeCache();
    expect((await upload('3.0.0')).status).toBe(201);
    expect((await hello()).status).toBe(404);
    expect(cachePrimed()).toBe(false);

    expect((await activate()).status).toBe(200);
    expect((await hello()).status).toBe(200);
    primeCache();
    const rollback = await send('POST', `/api/v1/plugins/${SLUG}/rollback`, {});
    expect(rollback.status).toBe(200);
    expect((await hello()).status).toBe(404);
    expect(cachePrimed()).toBe(false);

    expect((await activate()).status).toBe(200);
    primeCache();
    expect((await send('DELETE', `/api/v1/plugins/${SLUG}`)).status).toBe(200);
    expect((await hello()).status).toBe(404);
    expect(cachePrimed()).toBe(false);
  });

  it('a revocation unmounts the routes and drops cached pages', async () => {
    expect((await upload('2.0.0')).status).toBe(201);
    expect((await activate()).status).toBe(200);
    expect((await hello()).status).toBe(200);
    primeCache();
    const { db } = getDatabase(process.env.DATABASE_PATH);
    const done = await applyRevocations(db, [{ slug: SLUG, kind: 'plugin', versions: [], reason: 'Withdrawn for the test.' }]);
    expect(done).toEqual([SLUG]);
    expect((await hello()).status).toBe(404);
    expect(cachePrimed()).toBe(false);
  });
});
