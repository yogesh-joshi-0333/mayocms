import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { PACKAGE_DIR } from '../../src/server/config/paths.js';
import { runCli } from '../../src/server/cli.js';

describe('CLI scaffold:theme --astro and theme:build', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  let adminCookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const post = (path: string, body: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(adminCookie ? { Cookie: adminCookie } : {}) },
      body: JSON.stringify(body),
    });

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-theme-build-cli-'));
    mkdirSync(join(tempBaseDir, 'node_modules'), { recursive: true });
    symlinkSync(PACKAGE_DIR, join(tempBaseDir, 'node_modules', 'mayocms'), process.platform === 'win32' ? 'junction' : 'dir');

    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    await post('/api/v1/setup/install', {
      siteTitle: 'Prebuilt Shop',
      tagline: 'Fast',
      adminUsername: 'admin',
      adminEmail: 'admin@example.com',
      adminPassword: 'SuperSecret123!',
      databaseType: 'sqlite',
      branding: { brandName: 'Mayo', primaryColor: '#2563eb' },
    });
    const login = await post('/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' });
    adminCookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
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

  it('scaffolds an Astro theme, builds an astro-ssr ZIP, uploads, activates, and renders /', async () => {
    const out = await runCli(['scaffold:theme', 'shop', '--astro'], { baseDir: tempBaseDir });
    expect(out).toContain('shop');

    const themeDir = join(tempBaseDir, 'themes', 'shop');
    expect(existsSync(join(themeDir, 'templates', 'index.astro'))).toBe(true);
    // Sample content rides into the compiled ZIP, or a host that cannot build could never add it (HO3 + P2).
    const sample = JSON.stringify({ version: 1, posts: [{ type: 'page', slug: 'about', title: 'About', content: { type: 'doc', content: [] } }] });
    writeFileSync(join(themeDir, 'sample-content.json'), sample);

    const outZip = join(tempBaseDir, 'shop-prebuilt.zip');
    const buildOut = await runCli(['theme:build', themeDir, '--out', outZip], { baseDir: tempBaseDir });
    expect(buildOut).toContain('shop-prebuilt.zip');
    expect(existsSync(outZip)).toBe(true);

    const zip = new AdmZip(readFileSync(outZip));
    const manifestEntry = zip.getEntry('shop/theme.json');
    expect(manifestEntry).toBeTruthy();
    const manifest = JSON.parse(manifestEntry!.getData().toString('utf8')) as { type: string; entry: string };
    expect(manifest.type).toBe('astro-ssr');
    expect(manifest.entry).toBe('server/entry.mjs');
    expect(zip.getEntry('shop/server/entry.mjs')).toBeTruthy();
    expect(zip.getEntry('shop/sample-content.json')?.getData().toString('utf8')).toBe(sample);

    const upload = (confirmSha256?: string) => {
      const form = new FormData();
      if (confirmSha256) form.append('confirmSha256', confirmSha256);
      form.append('file', new Blob([new Uint8Array(readFileSync(outZip))], { type: 'application/zip' }), 'shop-prebuilt.zip');
      return fetch(`${baseUrl}/api/v1/themes/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: adminCookie }, body: form });
    };
    // Unsigned compiled code: the first upload explains the risk, the second one accepts exactly that file.
    const refused = await upload();
    expect(refused.status).toBe(409);
    const { error } = (await refused.json()) as { error: { code: string; details: { sha256: string; findings: string[] } } };
    expect(error.code).toBe('THEME_NEEDS_CONFIRMATION');
    expect(error.details.findings.length).toBeGreaterThan(0);
    expect((await upload('0'.repeat(64))).status).toBe(409);
    expect((await upload(error.details.sha256)).status).toBe(201);

    const actRes = await post('/api/v1/themes/shop/activate', {});
    expect(actRes.status).toBe(200);

    const homeRes = await fetch(`${baseUrl}/`);
    expect(homeRes.status).toBe(200);
    expect(await homeRes.text()).toContain('Prebuilt Shop');
  }, 180_000);
});
