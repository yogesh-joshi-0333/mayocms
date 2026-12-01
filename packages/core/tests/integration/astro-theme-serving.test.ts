import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  mkdtempSync,
  mkdirSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { PACKAGE_DIR } from '../../src/server/config/paths.js';
import { ensureActiveThemeBuild } from '../../src/server/services/themes/theme-service.js';

function makeThemeZip(files: Record<string, string>): Buffer {
  const zip = new AdmZip();
  for (const [name, content] of Object.entries(files)) {
    zip.addFile(name, Buffer.from(content, 'utf8'));
  }
  return zip.toBuffer();
}

describe('Astro theme serving, startup recovery, and runtime errors', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  let adminCookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const startApp = async () => {
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  };

  const stopApp = async () => {
    if (server) {
      server.closeAllConnections?.();
      server.close();
    }
    closeDatabase();
  };

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-astro-serve-'));
    mkdirSync(join(tempBaseDir, 'node_modules'), { recursive: true });
    symlinkSync(PACKAGE_DIR, join(tempBaseDir, 'node_modules', 'mayocms'), process.platform === 'win32' ? 'junction' : 'dir');

    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    await startApp();

    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({
        siteTitle: 'Themes',
        tagline: 't',
        adminUsername: 'admin',
        adminEmail: 'admin@example.com',
        adminPassword: 'SuperSecret123!',
        databaseType: 'sqlite',
        branding: { brandName: 'Mayo', primaryColor: '#3b82f6' },
      }),
    });

    const login = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ email: 'admin', password: 'SuperSecret123!' }),
    });
    adminCookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

    await fetch(`${baseUrl}/api/v1/content/post`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: adminCookie },
      body: JSON.stringify({
        title: 'Hello World',
        slug: 'hello-world',
        status: 'published',
      }),
    });

    const zip = makeThemeZip({
      'theme.json': JSON.stringify({ name: 'Serve Theme', slug: 'serve-theme', version: '1.0.0', type: 'astro' }),
      'pages/index.astro': `---
import { getSite } from 'mayocms/theme';
const site = await getSite();
---
<h1>OK {site.title}</h1>
`,
      'templates/single.astro': `---
throw new Error('boom');
---
<p>never</p>
`,
      'public/logo.svg': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>',
    });

    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip)], { type: 'application/zip' }), 'theme.zip');
    const upRes = await fetch(`${baseUrl}/api/v1/themes/upload`, {
      method: 'POST',
      headers: { Origin: baseUrl, Cookie: adminCookie },
      body: form,
    });
    expect(upRes.status).toBe(201);

    const actRes = await fetch(`${baseUrl}/api/v1/themes/serve-theme/activate`, {
      method: 'POST',
      headers: { Origin: baseUrl, Cookie: adminCookie },
    });
    expect(actRes.status).toBe(200);
  });

  afterAll(async () => {
    await stopApp();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('serves static assets, isolates route errors, and recovers missing or broken builds on startup', async () => {
    // 1. Static asset public/logo.svg -> 200
    const logoRes = await fetch(`${baseUrl}/logo.svg`, { signal: AbortSignal.timeout(20_000) });
    expect(logoRes.status).toBe(200);
    expect(await logoRes.text()).toContain('<svg');

    // 2. Runtime error in templates/single.astro -> 500, while / stays 200
    const errRes = await fetch(`${baseUrl}/post/hello-world`, { signal: AbortSignal.timeout(20_000) });
    expect(errRes.status).toBe(500);
    const homeOk = await fetch(`${baseUrl}/`, { signal: AbortSignal.timeout(20_000) });
    expect(homeOk.status).toBe(200);
    expect(await homeOk.text()).toContain('OK Themes');

    const buildsDir = join(tempBaseDir, '.mayo', 'theme-builds', 'serve-theme');
    const buildsBefore = readdirSync(buildsDir);

    // 3. Restart app -> ensureActiveThemeBuild returns 'ok', no new build folder, / still themed
    await stopApp();
    const { db: db1 } = getDatabase(process.env.DATABASE_PATH!);
    expect(await ensureActiveThemeBuild(db1, tempBaseDir)).toBe('ok');
    expect(readdirSync(buildsDir)).toEqual(buildsBefore);
    await startApp();
    const homeAfterRestart = await fetch(`${baseUrl}/`);
    expect(homeAfterRestart.status).toBe(200);
    expect(await homeAfterRestart.text()).toContain('OK Themes');

    // 4. Delete .mayo/theme-builds -> restart -> 'rebuilt' -> / still themed
    await stopApp();
    rmSync(join(tempBaseDir, '.mayo', 'theme-builds'), { recursive: true, force: true });
    const { db: db2 } = getDatabase(process.env.DATABASE_PATH!);
    expect(await ensureActiveThemeBuild(db2, tempBaseDir)).toBe('rebuilt');
    await startApp();
    const homeRebuilt = await fetch(`${baseUrl}/`);
    expect(homeRebuilt.status).toBe(200);
    expect(await homeRebuilt.text()).toContain('OK Themes');

    // 5. Break theme source + delete builds -> restart -> 'fallback-default' -> / has ap-header
    await stopApp();
    rmSync(join(tempBaseDir, '.mayo', 'theme-builds'), { recursive: true, force: true });
    writeFileSync(join(tempBaseDir, 'themes', 'serve-theme', 'pages', 'index.astro'), '<div>{</div>', 'utf8');
    const { db: db3 } = getDatabase(process.env.DATABASE_PATH!);
    expect(await ensureActiveThemeBuild(db3, tempBaseDir)).toBe('fallback-default');
    await startApp();
    const fallbackHome = await fetch(`${baseUrl}/`);
    expect(fallbackHome.status).toBe(200);
    expect(await fallbackHome.text()).toContain('ap-header');
  }, 180_000);
});
