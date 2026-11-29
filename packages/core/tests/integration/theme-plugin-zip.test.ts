import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, get as httpGet, type Server } from 'node:http';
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

  it('blocks sibling-folder path traversal on /theme-assets/ while serving valid assets', async () => {
    const zip = new AdmZip();
    zip.addFile(
      'asset-guard/theme.json',
      Buffer.from(
        JSON.stringify({
          slug: 'asset-guard',
          name: 'Asset Guard',
          version: '1.0.0',
          type: 'template',
        })
      )
    );
    zip.addFile('asset-guard/index.html', Buffer.from('<!doctype html><html><body>ok</body></html>'));
    zip.addFile('asset-guard/assets/style.css', Buffer.from('body { color: #111; }'));
    zip.addFile('asset-guard/assets-secret/secret.txt', Buffer.from('TOP_SECRET_SIBLING'));

    const form = new FormData();
    form.append(
      'file',
      new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }),
      'asset-guard.zip'
    );

    const uploadRes = await fetch(`${baseUrl}/api/v1/themes/upload`, {
      method: 'POST',
      headers: { Cookie: adminCookie },
      body: form,
    });
    expect(uploadRes.status).toBe(201);

    const activateRes = await fetch(`${baseUrl}/api/v1/themes/asset-guard/activate`, {
      method: 'POST',
      headers: { Cookie: adminCookie },
    });
    expect(activateRes.status).toBe(200);

    // Valid asset inside assets/ is served
    const validRes = await fetch(`${baseUrl}/theme-assets/style.css`);
    expect(validRes.status).toBe(200);
    expect(await validRes.text()).toContain('color: #111');

    // Raw HTTP request with unnormalized traversal to sibling folder `assets-secret/` must be blocked
    const rawTraversal = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const url = new URL(baseUrl);
      const req = httpGet(
        {
          hostname: url.hostname,
          port: Number(url.port),
          path: '/theme-assets/../assets-secret/secret.txt',
        },
        (res) => {
          let body = '';
          res.setEncoding('utf8');
          res.on('data', (chunk) => {
            body += chunk;
          });
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
        }
      );
      req.on('error', reject);
    });
    expect(rawTraversal.status).toBe(404);
    expect(rawTraversal.body).not.toContain('TOP_SECRET_SIBLING');

    // Clean up
    await fetch(`${baseUrl}/api/v1/themes/default/activate`, {
      method: 'POST',
      headers: { Cookie: adminCookie },
    });
    const delRes = await fetch(`${baseUrl}/api/v1/themes/asset-guard`, {
      method: 'DELETE',
      headers: { Cookie: adminCookie },
    });
    expect(delRes.status).toBe(200);
  });

  it('preserves existing theme when a subsequent ZIP update fails path validation', async () => {
    const goodZip = new AdmZip();
    goodZip.addFile(
      'keep-me/theme.json',
      Buffer.from(JSON.stringify({ slug: 'keep-me', name: 'Keep Me', version: '1.0.0', type: 'template' }))
    );
    goodZip.addFile('keep-me/index.html', Buffer.from('<!doctype html><html><body>V1_ORIGINAL</body></html>'));

    const goodForm = new FormData();
    goodForm.append('file', new Blob([new Uint8Array(goodZip.toBuffer())], { type: 'application/zip' }), 'keep-me.zip');
    expect(
      (await fetch(`${baseUrl}/api/v1/themes/upload`, { method: 'POST', headers: { Cookie: adminCookie }, body: goodForm })).status
    ).toBe(201);
    expect(
      (await fetch(`${baseUrl}/api/v1/themes/keep-me/activate`, { method: 'POST', headers: { Cookie: adminCookie } })).status
    ).toBe(200);

    // Malformed update with a Zip-Slip path must fail AND leave V1_ORIGINAL intact
    const badZip = new AdmZip();
    badZip.addFile(
      'keep-me/theme.json',
      Buffer.from(JSON.stringify({ slug: 'keep-me', name: 'Keep Me', version: '2.0.0', type: 'template' }))
    );
    badZip.addFile('keep-me/index.html', Buffer.from('<!doctype html><html><body>V2_BROKEN</body></html>'));
    badZip.addFile('keep-me/placeholder.txt', Buffer.from('pwned'));
    const slipEntry = badZip.getEntry('keep-me/placeholder.txt');
    if (slipEntry) slipEntry.entryName = 'keep-me/../../escape.txt';

    const badForm = new FormData();
    badForm.append('file', new Blob([new Uint8Array(badZip.toBuffer())], { type: 'application/zip' }), 'keep-me.zip');
    const badRes = await fetch(`${baseUrl}/api/v1/themes/upload`, {
      method: 'POST',
      headers: { Cookie: adminCookie },
      body: badForm,
    });
    expect(badRes.status).toBe(400);

    const homeHtml = await (await fetch(`${baseUrl}/`)).text();
    expect(homeHtml).toContain('V1_ORIGINAL');

    await fetch(`${baseUrl}/api/v1/themes/default/activate`, { method: 'POST', headers: { Cookie: adminCookie } });
    await fetch(`${baseUrl}/api/v1/themes/keep-me`, { method: 'DELETE', headers: { Cookie: adminCookie } });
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
