import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { publicRouteCache } from '../../src/server/services/cache/route-cache.js';

function extractCookie(setCookieHeader: string | null): string {
  if (!setCookieHeader) return '';
  return setCookieHeader.split(';')[0] ?? '';
}

function makeZipBuffer(files: Record<string, string>): Buffer {
  const zip = new AdmZip();
  for (const [name, content] of Object.entries(files)) {
    zip.addFile(name, Buffer.from(content, 'utf8'));
  }
  return zip.toBuffer();
}

describe('TASK 3: Plugin Permissions Catalogue, Consent & Enforcement', () => {
  let server: Server;
  let baseUrl: string;
  let tempBaseDir: string;
  let adminCookie: string;
  let prevBaseDir: string | undefined;
  let prevDbPath: string | undefined;

  beforeAll(async () => {
    prevBaseDir = process.env.ASTROPRESS_BASE_DIR;
    prevDbPath = process.env.DATABASE_PATH;

    tempBaseDir = mkdtempSync(join(tmpdir(), 'astropress-perms-'));
    process.env.ASTROPRESS_BASE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'astro-press.db');
    resetLoginRateLimits();
    publicRouteCache.invalidateAll();

    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind');
    baseUrl = `http://127.0.0.1:${addr.port}`;

    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        siteTitle: 'Perms Test',
        adminUsername: 'admin',
        adminEmail: 'admin@example.com',
        adminPassword: 'Password123!',
      }),
    });

    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin', password: 'Password123!' }),
    });
    adminCookie = extractCookie(loginRes.headers.get('set-cookie'));
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    closeDatabase();
    if (prevBaseDir === undefined) delete process.env.ASTROPRESS_BASE_DIR;
    else process.env.ASTROPRESS_BASE_DIR = prevBaseDir;
    if (prevDbPath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prevDbPath;
    rmSync(tempBaseDir, { recursive: true, force: true });
  });

  it('rejects manifests with unknown or wildcard permissions (hooks:*, http:fetch:*)', async () => {
    for (const badPerm of ['hooks:*', 'http:fetch:*', 'root:all']) {
      const zip = makeZipBuffer({
        'bad-perm/plugin.json': JSON.stringify({
          slug: 'bad-perm',
          name: 'Bad Perm',
          version: '1.0.0',
          entry: 'index.cjs',
          permissions: [badPerm],
        }),
        'bad-perm/index.cjs': 'module.exports = { register() {} };',
      });
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(zip)], { type: 'application/zip' }), 'bad.zip');
      const res = await fetch(`${baseUrl}/api/v1/plugins/upload`, {
        method: 'POST',
        headers: { Cookie: adminCookie },
        body: form,
      });
      expect(res.status).toBe(400);
    }
  });

  it('requires grantedPermissions matching manifest on activation (400 if missing/mismatched)', async () => {
    const zip = makeZipBuffer({
      'consent-test/plugin.json': JSON.stringify({
        slug: 'consent-test',
        name: 'Consent Test',
        version: '1.0.0',
        entry: 'index.cjs',
        permissions: ['posts:read', 'options:own'],
      }),
      'consent-test/index.cjs': 'module.exports = { register() {} };',
    });
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip)], { type: 'application/zip' }), 'consent.zip');
    expect(
      (
        await fetch(`${baseUrl}/api/v1/plugins/upload`, {
          method: 'POST',
          headers: { Cookie: adminCookie },
          body: form,
        })
      ).status
    ).toBe(201);

    // Missing body -> 400
    const missingRes = await fetch(`${baseUrl}/api/v1/plugins/consent-test/toggle`, {
      method: 'POST',
      headers: { Cookie: adminCookie },
    });
    expect(missingRes.status).toBe(400);

    // Partial permissions -> 400
    const partialRes = await fetch(`${baseUrl}/api/v1/plugins/consent-test/toggle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ grantedPermissions: ['posts:read'] }),
    });
    expect(partialRes.status).toBe(400);

    // Exact match -> 200
    const okRes = await fetch(`${baseUrl}/api/v1/plugins/consent-test/toggle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ grantedPermissions: ['posts:read', 'options:own'] }),
    });
    expect(okRes.status).toBe(200);
  });

  it('enforces granted permissions for hooks, routes, posts, options, storage, and http:fetch', async () => {
    // 1. Plugin tries to register a hook it was NOT granted -> fails activation
    const ungrantedHookZip = makeZipBuffer({
      'no-hook-perm/plugin.json': JSON.stringify({
        slug: 'no-hook-perm',
        name: 'No Hook Perm',
        version: '1.0.0',
        entry: 'index.cjs',
        permissions: [],
      }),
      'no-hook-perm/index.cjs': `module.exports = { register(ctx) { ctx.hooks.on('save_post', () => {}); } };`,
    });
    const f1 = new FormData();
    f1.append('file', new Blob([new Uint8Array(ungrantedHookZip)], { type: 'application/zip' }), 'nh.zip');
    expect(
      (
        await fetch(`${baseUrl}/api/v1/plugins/upload`, {
          method: 'POST',
          headers: { Cookie: adminCookie },
          body: f1,
        })
      ).status
    ).toBe(201);

    const t1 = await fetch(`${baseUrl}/api/v1/plugins/no-hook-perm/toggle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ grantedPermissions: [] }),
    });
    expect(t1.status).toBe(500);

    // 2. Plugin with specific permissions: allowed APIs succeed, ungranted APIs reject with exact message
    const apiZip = makeZipBuffer({
      'scoped-api/plugin.json': JSON.stringify({
        slug: 'scoped-api',
        name: 'Scoped API',
        version: '1.0.0',
        entry: 'index.cjs',
        permissions: ['rest:register', 'posts:read', 'options:own', 'storage'],
      }),
      'scoped-api/index.cjs': `
        module.exports = {
          register(ctx) {
            const r = ctx.createRouter();
            r.get('/probe', async (_req, res) => {
              const published = await ctx.posts.list();
              await ctx.options.set('k', 'v1');
              const optVal = await ctx.options.get('k');
              await ctx.storage.set('s', { ok: true });
              const stVal = await ctx.storage.get('s');

              const denied = {};
              try { await ctx.posts.create({ title: 'X' }); } catch (e) { denied.write = e.message; }
              try { await ctx.options.readCore('site_title'); } catch (e) { denied.coreOpt = e.message; }
              try { await ctx.http.fetch('https://example.com'); } catch (e) { denied.http = e.message; }

              res.json({
                publishedCount: published.length,
                optVal,
                stVal,
                denied,
              });
            });
            ctx.mountApiRouter('/scoped-api', r);
          }
        };
      `,
    });
    const f2 = new FormData();
    f2.append('file', new Blob([new Uint8Array(apiZip)], { type: 'application/zip' }), 'scoped.zip');
    expect(
      (
        await fetch(`${baseUrl}/api/v1/plugins/upload`, {
          method: 'POST',
          headers: { Cookie: adminCookie },
          body: f2,
        })
      ).status
    ).toBe(201);

    expect(
      (
        await fetch(`${baseUrl}/api/v1/plugins/scoped-api/toggle`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
          body: JSON.stringify({
            grantedPermissions: ['rest:register', 'posts:read', 'options:own', 'storage'],
          }),
        })
      ).status
    ).toBe(200);

    const probeRes = await fetch(`${baseUrl}/api/v1/scoped-api/probe`);
    expect(probeRes.status).toBe(200);
    const probeJson = (await probeRes.json()) as {
      publishedCount: number;
      optVal: string;
      denied: { write: string; coreOpt: string; http: string };
    };
    expect(probeJson.optVal).toBe('v1');
    expect(probeJson.denied.write).toBe('Plugin "scoped-api" lacks permission "posts:write".');
    expect(probeJson.denied.coreOpt).toBe(
      'Plugin "scoped-api" lacks permission "options:read:site_title".'
    );
    expect(probeJson.denied.http).toBe(
      'Plugin "scoped-api" lacks permission "http:fetch:example.com".'
    );
  });
});
