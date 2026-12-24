import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import express from 'express';
import pino from 'pino';

// Counts every security scan, still running the real scanner.
const scans = vi.hoisted(() => ({ count: 0 }));
vi.mock('../../src/server/services/shared/security-scanner.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/server/services/shared/security-scanner.js')>();
  return {
    ...real,
    scanPackageSecurity: (...args: Parameters<typeof real.scanPackageSecurity>) => {
      scans.count += 1;
      return real.scanPackageSecurity(...args);
    },
  };
});

const { createApp } = await import('../../src/server/app.js');
const { closeDatabase, getDatabase } = await import('../../src/server/db/client.js');
const { resetRateLimiters } = await import('../../src/server/middleware/rate-limit.js');
const { findServedTheme, handleCustomThemeRequest } = await import('../../src/server/services/themes/theme-service.js');

// Scan C9: with an uploaded theme active, every public page view listed all installed themes and
// security-scanned every file of each one. A page view now reads only the active theme's manifest.
describe('custom theme: page views do not rescan themes', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  let site: Server;
  let siteUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const upload = async (slug: string) => {
    const zip = new AdmZip();
    zip.addFile(`${slug}/theme.json`, Buffer.from(JSON.stringify({ slug, name: slug, version: '1.0.0', type: 'template' })));
    zip.addFile(`${slug}/index.html`, Buffer.from(`<!doctype html><html><head><title>{{pageTitle}}</title></head><body><main class="${slug}">{{content}}</main></body></html>`));
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), `${slug}.zip`);
    const res = await fetch(`${baseUrl}/api/v1/themes/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form });
    expect(res.status, await res.clone().text()).toBe(201);
  };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-theme-rescan-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ siteTitle: 'Scan Site', tagline: 'Tag', adminUsername: 'admin', adminEmail: 'a@r.test', adminPassword: 'Password123' }),
    });
    const front = express();
    front.use((req, res, next) => {
      void handleCustomThemeRequest(getDatabase(process.env.DATABASE_PATH!).db, req, res, next).catch(next);
    });
    front.use((req, res) => {
      res.status(200).type('text/plain').send(`CORE ${req.path}`);
    });
    site = front.listen(0);
    await new Promise<void>((r) => site.once('listening', () => r()));
    siteUrl = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
    cookie = ((await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ email: 'a@r.test', password: 'Password123' }),
    })).headers.get('set-cookie') ?? '').split(';')[0] ?? '';

    await upload('alpha');
    await upload('beta');
    const on = await fetch(`${baseUrl}/api/v1/themes/beta/activate`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie } });
    expect(on.status, await on.clone().text()).toBe(200);
  });

  afterAll(async () => {
    closeDatabase();
    await new Promise<void>((r) => server.close(() => r()));
    await new Promise<void>((r) => site.close(() => r()));
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('serves the active theme without scanning any theme', async () => {
    scans.count = 0;
    for (let i = 0; i < 3; i++) {
      const res = await fetch(`${siteUrl}/`);
      expect(res.status).toBe(200);
      expect(await res.text()).toContain('<main class="beta">');
    }
    expect(scans.count).toBe(0);
  });

  it('still scans when the admin lists themes', async () => {
    scans.count = 0;
    const res = await fetch(`${baseUrl}/api/v1/themes`, { headers: { Cookie: cookie } });
    expect(res.status).toBe(200);
    expect(scans.count).toBe(2);
  });

  it('finds a theme whose folder is not named after its slug, and nothing for default or unknown slugs', () => {
    const dir = join(siteDir, 'themes', 'gamma-folder');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'theme.json'), JSON.stringify({ slug: 'gamma', name: 'Gamma', version: '1.0.0', type: 'template' }));
    expect(findServedTheme('gamma', siteDir)).toMatchObject({ slug: 'gamma', directory: dir, type: 'template' });
    expect(findServedTheme('beta', siteDir)).toMatchObject({ slug: 'beta', directory: join(siteDir, 'themes', 'beta') });
    expect(findServedTheme('default', siteDir)).toBeNull();
    expect(findServedTheme('nope', siteDir)).toBeNull();
  });
});
