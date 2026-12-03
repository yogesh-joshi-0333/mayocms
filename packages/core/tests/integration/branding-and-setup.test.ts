import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

// 1x1 transparent PNG
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
);

describe('G15: branding settings, setup logo upload, and /setup redirect', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const send = (method: string, path: string, body?: unknown, auth = true) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        ...(auth && cookie ? { Cookie: cookie } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-g15-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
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

  it('allows uploading a logo before installation and rejects invalid files', async () => {
    const badForm = new FormData();
    badForm.append('file', new Blob([Buffer.from('<svg></svg>')], { type: 'image/svg+xml' }), 'bad.svg');
    const badRes = await fetch(`${baseUrl}/api/v1/setup/logo`, {
      method: 'POST',
      headers: { Origin: baseUrl },
      body: badForm,
    });
    expect(badRes.status).toBe(400);

    const goodForm = new FormData();
    goodForm.append('file', new Blob([TINY_PNG], { type: 'image/png' }), 'logo.png');
    const goodRes = await fetch(`${baseUrl}/api/v1/setup/logo`, {
      method: 'POST',
      headers: { Origin: baseUrl },
      body: goodForm,
    });
    expect(goodRes.status).toBe(201);
    const json = (await goodRes.json()) as { success: boolean; data: { url: string } };
    expect(json.success).toBe(true);
    expect(json.data.url).toMatch(/^\/uploads\/setup-logo-.*\.webp$/);
  });

  it('redirects GET /setup to /admin after install and locks POST /api/v1/setup/logo', async () => {
    const install = await send(
      'POST',
      '/api/v1/setup/install',
      {
        siteTitle: 'Brand Site',
        tagline: 'Tagline',
        adminUsername: 'admin',
        adminEmail: 'admin@example.com',
        adminPassword: 'SuperSecret123!',
        databaseType: 'sqlite',
        branding: { brandName: 'Mayo', primaryColor: '#2563eb' },
      },
      false
    );
    expect(install.status).toBe(200);

    const login = await send(
      'POST',
      '/api/v1/auth/login',
      { email: 'admin', password: 'SuperSecret123!' },
      false
    );
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

    const setupRes = await fetch(`${baseUrl}/setup`, { redirect: 'manual' });
    expect(setupRes.status).toBe(302);
    expect(setupRes.headers.get('location')).toBe('/admin');

    const lockedLogoForm = new FormData();
    lockedLogoForm.append('file', new Blob([TINY_PNG], { type: 'image/png' }), 'logo.png');
    const lockedRes = await fetch(`${baseUrl}/api/v1/setup/logo`, {
      method: 'POST',
      headers: { Origin: baseUrl },
      body: lockedLogoForm,
    });
    expect(lockedRes.status).toBe(403);
  });

  it('validates and round-trips faviconUrl, footerText, and fontFamily and renders them in public HTML', async () => {
    const badFont = await send('PUT', '/api/v1/settings', {
      siteTitle: 'Brand Site',
      siteTagline: 'Tagline',
      brandName: 'Mayo',
      primaryColor: '#2563eb',
      fontFamily: 'comic-sans',
    });
    expect(badFont.status).toBe(400);

    const longFooter = await send('PUT', '/api/v1/settings', {
      siteTitle: 'Brand Site',
      siteTagline: 'Tagline',
      brandName: 'Mayo',
      primaryColor: '#2563eb',
      footerText: 'x'.repeat(301),
    });
    expect(longFooter.status).toBe(400);

    const update = await send('PUT', '/api/v1/settings', {
      siteTitle: 'Brand Site',
      siteTagline: 'Tagline',
      brandName: 'Mayo',
      primaryColor: '#2563eb',
      faviconUrl: '/uploads/custom-icon.webp',
      footerText: 'Custom <b>escaped</b> footer',
      fontFamily: 'serif',
    });
    expect(update.status).toBe(200);

    const publicGet = await send('GET', '/api/v1/settings', undefined, false);
    expect(publicGet.status).toBe(200);
    const settingsJson = (await publicGet.json()) as {
      data: { faviconUrl: string; footerText: string; fontFamily: string };
    };
    expect(settingsJson.data.faviconUrl).toBe('/uploads/custom-icon.webp');
    expect(settingsJson.data.footerText).toBe('Custom <b>escaped</b> footer');
    expect(settingsJson.data.fontFamily).toBe('serif');

    const htmlRes = await fetch(`${baseUrl}/`);
    expect(htmlRes.status).toBe(200);
    const html = await htmlRes.text();
    expect(html).toContain('href="/uploads/custom-icon.webp"');
    expect(html).toContain('Custom &lt;b&gt;escaped&lt;/b&gt; footer');
    expect(html).not.toContain('All rights reserved.');
    expect(html).toContain('Georgia');
  });
});
