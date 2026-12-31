import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { extractPackageZip } from '../../src/server/services/shared/zip-utils.js';
import { installOrUpdateFromMarketplace } from '../../src/server/services/marketplace/marketplace-service.js';
import { deleteTheme } from '../../src/server/services/themes/theme-service.js';
import { deleteCustomPlugin } from '../../src/server/services/plugins/plugin-loader.js';

function makeZip(files: Record<string, string>): Buffer {
  const zip = new AdmZip();
  for (const [k, v] of Object.entries(files)) {
    zip.addFile(k, Buffer.from(v, 'utf8'));
  }
  return zip.toBuffer();
}

describe('V1 security review: themes, plugins, marketplace, and ZIPs', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const post = (path: string, body: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(cookie ? { Cookie: cookie } : {}) },
      body: JSON.stringify(body),
    });

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-v1-sec-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    await post('/api/v1/setup/install', {
      siteTitle: 'V1 Security',
      tagline: 't',
      adminUsername: 'admin',
      adminEmail: 'admin@example.com',
      adminPassword: 'SuperSecret123!',
      databaseType: 'sqlite',
      branding: { brandName: 'Mayo', primaryColor: '#2563eb' },
    });
    const login = await post('/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  });

  afterAll(async () => {
    if (baseUrl) await post('/api/v1/themes/default/activate', {});
    server?.close();
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('blocks theme.json assetsDir path traversal and directory sendFile 500s', async () => {
    const zip = makeZip({
      'theme.json': JSON.stringify({
        slug: 'evil-assets',
        name: 'Evil Assets',
        version: '1.0.0',
        type: 'template',
        assetsDir: '../../data',
      }),
      'index.html': '<h1>Hi</h1>',
      'assets/ok.txt': 'ok',
    });
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip)], { type: 'application/zip' }), 'evil-assets.zip');
    const up = await fetch(`${baseUrl}/api/v1/themes/upload`, {
      method: 'POST',
      headers: { Origin: baseUrl, Cookie: cookie },
      body: form,
    });
    // Manifest v2 refuses a traversing assetsDir at upload (400): the theme is never
    // installed, so it can never be activated or served from outside its folder.
    expect(up.status).toBe(400);
    expect((await post('/api/v1/themes/evil-assets/activate', {})).status).not.toBe(200);

    // A valid theme still activates, and asset serving stays inside its assets folder:
    // the real asset is served, the database and the folder itself are not.
    const goodZip = makeZip({
      'theme.json': JSON.stringify({ slug: 'good-assets', name: 'Good', version: '1.0.0', type: 'template' }),
      'index.html': '<h1>Hi</h1>',
      'assets/ok.txt': 'ok',
    });
    const goodForm = new FormData();
    goodForm.append('file', new Blob([new Uint8Array(goodZip)], { type: 'application/zip' }), 'good-assets.zip');
    const goodUp = await fetch(`${baseUrl}/api/v1/themes/upload`, {
      method: 'POST',
      headers: { Origin: baseUrl, Cookie: cookie },
      body: goodForm,
    });
    expect(goodUp.status).toBe(201);
    expect((await post('/api/v1/themes/good-assets/activate', {})).status).toBe(200);
    expect((await fetch(`${baseUrl}/theme-assets/ok.txt`)).status).toBe(200);

    const dbLeak = await fetch(`${baseUrl}/theme-assets/mayo.db`);
    expect(dbLeak.status).toBe(404);

    const dirReq = await fetch(`${baseUrl}/theme-assets/`);
    expect(dirReq.status).toBe(404);
  });

  it('rejects slug traversal in deleteTheme and deleteCustomPlugin', async () => {
    const { db } = getDatabase(process.env.DATABASE_PATH!);
    const sentinel = join(tempBaseDir, 'data', 'keep.txt');
    writeFileSync(sentinel, 'keep');

    await expect(deleteTheme(db, '../data', tempBaseDir)).rejects.toThrow();
    expect(existsSync(sentinel)).toBe(true);

    await expect(deleteCustomPlugin(db, '../data', tempBaseDir)).rejects.toThrow();
    expect(existsSync(sentinel)).toBe(true);
  });

  it('blocks private/metadata/IPv6 loopback URLs in marketplace install', async () => {
    const { db } = getDatabase(process.env.DATABASE_PATH!);
    const mockFetch = async () =>
      new Response(
        JSON.stringify({
          items: [
            {
              slug: 'ssrf-plugin',
              kind: 'plugin',
              name: 'SSRF',
              version: '1.0.0',
              downloadUrl: 'https://169.254.169.254/latest/meta-data/evil.zip',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );

    await expect(
      installOrUpdateFromMarketplace(db, 'ssrf-plugin', 'plugin', tempBaseDir, {
        registryUrl: 'https://marketplace.example.com/catalog.json',
        fetchFn: mockFetch as typeof fetch,
      })
    ).rejects.toThrow(/public host|HTTPS/i);
  });

  it('extracts Windows-backslash ZIP entries cleanly', () => {
    const outRoot = join(tempBaseDir, 'win-zip-test');
    mkdirSync(outRoot, { recursive: true });
    const zip = makeZip({
      'win-theme\\theme.json': JSON.stringify({ slug: 'win-theme', name: 'Win', version: '1.0.0' }),
      'win-theme\\index.html': '<h1>Win</h1>',
    });
    const res = extractPackageZip(zip, 'theme.json', () => join(outRoot, 'win-theme'));
    expect(existsSync(join(res.targetDir, 'index.html'))).toBe(true);
  });

  it('refuses ZIP entry names that Windows would write under another name', () => {
    // "a.js::$DATA" is a.js's main stream on Windows, and Windows drops trailing dots and spaces ("a.js." is
    // a.js): a check on the archive name would not see the file that is actually written.
    const outRoot = join(tempBaseDir, 'win-names-test');
    mkdirSync(outRoot, { recursive: true });
    for (const name of ['assets/menu.js::$DATA', 'assets/menu.js:x', 'assets/menu.js.', 'assets/menu.js ', 'assets./menu.css']) {
      const zip = makeZip({ 'theme.json': JSON.stringify({ slug: 'win-names', name: 'W', version: '1.0.0' }), 'index.html': '<h1>W</h1>', [name]: 'x' });
      expect(() => extractPackageZip(zip, 'theme.json', () => join(outRoot, 'win-names')), name).toThrow(/Unsafe archive path/);
    }
  });

  it.skipIf(process.platform === 'win32')('serves theme assets only from inside the assets folder (symlinks resolved)', async () => {
    const zip = makeZip({
      'theme.json': JSON.stringify({ slug: 'link-theme', name: 'Link', version: '1.0.0', type: 'template' }),
      'index.html': '<h1>{{content}}</h1>',
      'assets/ok.css': 'body{}',
    });
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip)], { type: 'application/zip' }), 'link-theme.zip');
    const up = await fetch(`${baseUrl}/api/v1/themes/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form });
    expect(up.status).toBe(201);
    expect((await post('/api/v1/themes/link-theme/activate', {})).status).toBe(200);

    writeFileSync(join(tempBaseDir, 'outside-secret.txt'), 'secret');
    symlinkSync(join(tempBaseDir, 'outside-secret.txt'), join(tempBaseDir, 'themes', 'link-theme', 'assets', 'leak.txt'));
    expect((await fetch(`${baseUrl}/theme-assets/ok.css`)).status).toBe(200);
    expect((await fetch(`${baseUrl}/theme-assets/leak.txt`)).status).toBe(404);
  });
});
