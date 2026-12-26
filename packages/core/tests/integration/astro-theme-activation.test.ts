import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { PACKAGE_DIR } from '../../src/server/config/paths.js';

function makeThemeZip(files: Record<string, string>): Buffer {
  const zip = new AdmZip();
  for (const [name, content] of Object.entries(files)) {
    zip.addFile(name, Buffer.from(content, 'utf8'));
  }
  return zip.toBuffer();
}

describe('Astro theme install, activation, permissions, and rebuild', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  let adminCookie = '';
  let editorCookie = '';
  let pluginMgrCookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const send = (method: string, path: string, body?: unknown, cookie = adminCookie) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        Origin: baseUrl,
        ...(cookie ? { Cookie: cookie } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });

  const uploadZip = async (zipBuf: Buffer, cookie = adminCookie) => {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zipBuf)], { type: 'application/zip' }), 'theme.zip');
    return fetch(`${baseUrl}/api/v1/themes/upload`, {
      method: 'POST',
      headers: { Origin: baseUrl, Cookie: cookie },
      body: form,
    });
  };

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-astro-act-'));
    mkdirSync(join(tempBaseDir, 'node_modules'), { recursive: true });
    symlinkSync(PACKAGE_DIR, join(tempBaseDir, 'node_modules', 'mayocms'), process.platform === 'win32' ? 'junction' : 'dir');

    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    await send(
      'POST',
      '/api/v1/setup/install',
      {
        siteTitle: 'Themes',
        tagline: 't',
        adminUsername: 'admin',
        adminEmail: 'admin@example.com',
        adminPassword: 'SuperSecret123!',
        databaseType: 'sqlite',
        branding: { brandName: 'Mayo', primaryColor: '#3b82f6' },
      },
      ''
    );

    const login = await send(
      'POST',
      '/api/v1/auth/login',
      { email: 'admin', password: 'SuperSecret123!' },
      ''
    );
    adminCookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

    await send('POST', '/api/v1/content/post', {
      title: 'Hello World',
      slug: 'hello-world',
      status: 'published',
    });

    // Create a custom role with settings:manage ONLY (no plugins:manage)
    const roleRes = await (
      await send('POST', '/api/v1/users/roles', {
        name: 'Theme Uploader',
        permissions: ['settings:manage'],
      })
    ).json() as { data: { id: string } };

    await send('POST', '/api/v1/users', {
      username: 'themeuser',
      email: 'themeuser@example.com',
      displayName: 'Theme User',
      password: 'UserSecret123!',
      roleId: roleRes.data.id,
    });

    const edLogin = await send(
      'POST',
      '/api/v1/auth/login',
      { email: 'themeuser', password: 'UserSecret123!' },
      ''
    );
    editorCookie = (edLogin.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

    // settings:manage + plugins:manage but NOT super-admin: still must not run theme server code
    const pmRole = await (
      await send('POST', '/api/v1/users/roles', { name: 'Plugin Manager', permissions: ['settings:manage', 'plugins:manage'] })
    ).json() as { data: { id: string } };
    await send('POST', '/api/v1/users', {
      username: 'pluginmgr',
      email: 'pluginmgr@example.com',
      displayName: 'Plugin Manager',
      password: 'UserSecret123!',
      roleId: pmRole.data.id,
    });
    const pmLogin = await send('POST', '/api/v1/auth/login', { email: 'pluginmgr', password: 'UserSecret123!' }, '');
    pluginMgrCookie = (pmLogin.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  });

  afterAll(() => {
    server?.close();
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('enforces permissions, validates packages, activates with fallback, and handles concurrent rebuilds', async () => {
    const okZip = makeThemeZip({
      'theme.json': JSON.stringify({ name: 'OK Theme', slug: 'ok-theme', version: '1.0.0', type: 'astro' }),
      'pages/index.astro': `---
import { getSite } from 'mayocms/theme';
const site = await getSite();
---
<h1>OK {site.title}</h1>
`,
    });

    // Without plugins:manage -> 403
    const forbidRes = await uploadZip(okZip, editorCookie);
    expect(forbidRes.status).toBe(403);

    // plugins:manage alone is not enough (MAYO-05): only a super-admin may upload Astro themes
    expect((await uploadZip(okZip, pluginMgrCookie)).status).toBe(403);

    // As admin -> 201
    const okUpload = await uploadZip(okZip, adminCookie);
    expect(okUpload.status).toBe(201);

    // Missing templates/index.astro and pages/index.astro -> 400 INVALID_THEME_PACKAGE
    const emptyZip = makeThemeZip({
      'theme.json': JSON.stringify({ name: 'Empty', slug: 'empty-theme', version: '1.0.0', type: 'astro' }),
      'README.md': 'no entry',
    });
    const badPkgRes = await uploadZip(emptyZip, adminCookie);
    expect(badPkgRes.status).toBe(400);
    const badPkgBody = (await badPkgRes.json()) as { error: { code: string } };
    expect(badPkgBody.error.code).toBe('INVALID_THEME_PACKAGE');

    // Activate ok-theme -> 200 and renders / + /post/hello-world
    const actRes = await send('POST', '/api/v1/themes/ok-theme/activate');
    expect(actRes.status).toBe(200);

    const homeRes = await fetch(`${baseUrl}/`);
    expect(homeRes.status).toBe(200);
    expect(await homeRes.text()).toContain('OK Themes');

    const postRes = await fetch(`${baseUrl}/post/hello-world`);
    expect(postRes.status).toBe(200);
    expect(postRes.headers.get('X-Mayo-Template')).toBeTruthy();

    // Upload bad-import -> 201, activate -> 422, active theme stays ok-theme, build status has lastError
    const badImportZip = makeThemeZip({
      'theme.json': JSON.stringify({ name: 'Bad Import', slug: 'bad-import', version: '1.0.0', type: 'astro' }),
      'pages/index.astro': `---
import x from 'some-npm-pkg';
---
<h1>{String(x)}</h1>
`,
    });
    expect((await uploadZip(badImportZip, adminCookie)).status).toBe(201);
    const badAct = await send('POST', '/api/v1/themes/bad-import/activate');
    expect(badAct.status).toBe(422);

    const stillOk = await fetch(`${baseUrl}/`);
    expect(await stillOk.text()).toContain('OK Themes');

    const statusRes = await (await send('GET', '/api/v1/themes/bad-import/build')).json() as {
      data: { lastError: string | null };
    };
    expect(statusRes.data.lastError).toContain('some-npm-pkg');

    // Two parallel rebuilds -> [200, 409]
    const [r1, r2] = await Promise.all([
      send('POST', '/api/v1/themes/ok-theme/rebuild'),
      send('POST', '/api/v1/themes/ok-theme/rebuild'),
    ]);
    expect([r1.status, r2.status].sort()).toEqual([200, 409]);
  }, 180000);
});
