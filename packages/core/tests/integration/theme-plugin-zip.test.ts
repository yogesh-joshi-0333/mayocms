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
import { deactivatePluginRuntime } from '../../src/server/services/plugins/plugin-loader.js';

function extractCookie(setCookieHeader: string | null): string {
  if (!setCookieHeader) return '';
  return setCookieHeader.split(';')[0] ?? '';
}

describe('Phase 7: WordPress-Style Theme & Plugin ZIP Upload + Hot-Swap', () => {
  let server: Server;
  let baseUrl: string;
  let tempBaseDir: string;
  let adminCookie: string;
  let prevBaseDir: string | undefined;
  let prevDbPath: string | undefined;

  beforeAll(async () => {
    prevBaseDir = process.env.MAYO_SITE_DIR;
    prevDbPath = process.env.DATABASE_PATH;

    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-wp-eco-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetLoginRateLimits();
    publicRouteCache.invalidateAll();

    const logger = pino({ level: 'silent' });
    const app = await createApp({ logger });
    server = createServer(app);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('Failed to bind ephemeral port');
    }
    baseUrl = `http://127.0.0.1:${addr.port}`;

    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        siteTitle: 'Framework Showcase',
        adminUsername: 'admin',
        adminEmail: 'admin@eco.test',
        adminPassword: 'Password123',
      }),
    });

    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@eco.test', password: 'Password123' }),
    });
    adminCookie = extractCookie(loginRes.headers.get('set-cookie'));
  });

  afterAll(async () => {
    closeDatabase();
    resetLoginRateLimits();
    publicRouteCache.invalidateAll();
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });

    if (prevBaseDir === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prevBaseDir;

    if (prevDbPath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prevDbPath;

    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it('uploads a custom theme ZIP, hot-switches active theme on /, and deletes cleanly', async () => {
    const zip = new AdmZip();
    zip.addFile(
      'minimal-dark/theme.json',
      Buffer.from(
        JSON.stringify({
          slug: 'minimal-dark',
          name: 'Minimal Dark',
          version: '1.0.0',
          type: 'template',
        })
      )
    );
    zip.addFile(
      'minimal-dark/index.html',
      Buffer.from(
        '<!doctype html><html><body><h1>CUSTOM THEME: {{siteTitle}}</h1><main>{{content}}</main></body></html>'
      )
    );

    const form = new FormData();
    form.append(
      'file',
      new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }),
      'minimal-dark.zip'
    );

    const uploadRes = await fetch(`${baseUrl}/api/v1/themes/upload`, {
      method: 'POST',
      headers: { Cookie: adminCookie },
      body: form,
    });
    expect(uploadRes.status).toBe(201);

    // Activate custom theme
    const activateRes = await fetch(`${baseUrl}/api/v1/themes/minimal-dark/activate`, {
      method: 'POST',
      headers: { Cookie: adminCookie },
    });
    expect(activateRes.status).toBe(200);

    // Public homepage now renders custom theme immediately
    const homeRes = await fetch(`${baseUrl}/`);
    expect(homeRes.status).toBe(200);
    const homeHtml = await homeRes.text();
    expect(homeHtml).toContain('CUSTOM THEME: Framework Showcase');

    // Switch back to default and delete custom theme
    await fetch(`${baseUrl}/api/v1/themes/default/activate`, {
      method: 'POST',
      headers: { Cookie: adminCookie },
    });
    const delRes = await fetch(`${baseUrl}/api/v1/themes/minimal-dark`, {
      method: 'DELETE',
      headers: { Cookie: adminCookie },
    });
    expect(delRes.status).toBe(200);
  });

  it('uploads a custom JS plugin ZIP, activates it, and hot-mounts its API route without restart', async () => {
    const zip = new AdmZip();
    zip.addFile(
      'hello-world/plugin.json',
      Buffer.from(
        JSON.stringify({
          slug: 'hello-world',
          name: 'Hello World Plugin',
          version: '1.0.0',
          entry: 'index.cjs',
          apiPrefix: '/hello',
          permissions: ['rest:register'],
        })
      )
    );
    zip.addFile(
      'hello-world/index.cjs',
      Buffer.from(`
        exports.register = function register(ctx) {
          const r = ctx.createRouter();
          r.get('/ping', (_req, res) => res.json({ success: true, data: { pong: true } }));
          ctx.mountApiRouter('/hello', r);
        };
      `)
    );

    const form = new FormData();
    form.append(
      'file',
      new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }),
      'hello-world.zip'
    );

    const uploadRes = await fetch(`${baseUrl}/api/v1/plugins/upload`, {
      method: 'POST',
      headers: { Cookie: adminCookie },
      body: form,
    });
    expect(uploadRes.status).toBe(201);

    // Activate plugin with explicit consent
    const toggleRes = await fetch(`${baseUrl}/api/v1/plugins/hello-world/toggle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ grantedPermissions: ['rest:register'] }),
    });
    expect(toggleRes.status).toBe(200);

    // Hot-mounted endpoint works immediately without server restart (forced to /<plugin-slug>)!
    const pingRes = await fetch(`${baseUrl}/api/v1/hello-world/ping`);
    expect(pingRes.status).toBe(200);
    const pingBody = (await pingRes.json()) as { data: { pong: boolean } };
    expect(pingBody.data.pong).toBe(true);

    // Restart: the worker process is gone but the DB still marks the plugin active.
    await deactivatePluginRuntime('hello-world');
    expect((await fetch(`${baseUrl}/api/v1/hello-world/ping`)).status).not.toBe(200);
    await createApp({ logger: pino({ level: 'silent' }) });
    expect((await fetch(`${baseUrl}/api/v1/hello-world/ping`)).status).toBe(200);

    // Re-upload replaces the code: plugin stops and needs fresh consent.
    const reupload = new FormData();
    reupload.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), 'hello-world.zip');
    const reuploadRes = await fetch(`${baseUrl}/api/v1/plugins/upload`, {
      method: 'POST',
      headers: { Cookie: adminCookie },
      body: reupload,
    });
    expect(reuploadRes.status).toBe(201);
    const reuploadBody = (await reuploadRes.json()) as { data: { plugin: { isActive: boolean } } };
    expect(reuploadBody.data.plugin.isActive).toBe(false);
    expect((await fetch(`${baseUrl}/api/v1/hello-world/ping`)).status).toBe(404);
  });
});
