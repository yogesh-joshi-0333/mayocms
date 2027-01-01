import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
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
    expect(badFont.status).toBe(422);

    const longFooter = await send('PUT', '/api/v1/settings', {
      siteTitle: 'Brand Site',
      siteTagline: 'Tagline',
      brandName: 'Mayo',
      primaryColor: '#2563eb',
      footerText: 'x'.repeat(301),
    });
    expect(longFooter.status).toBe(422);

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

  it('A14: PATCH saves only the sent fields, so a stale admin colour save keeps comment moderation off', async () => {
    const full = await send('PUT', '/api/v1/settings', {
      siteTitle: 'Patch Site',
      siteTagline: 'Keep me',
      brandName: 'Mayo',
      primaryColor: '#2563eb',
      footerText: 'Keep footer',
      commentModeration: false,
    });
    expect(full.status).toBe(200);

    expect((await send('PATCH', '/api/v1/settings', { adminColor: '#6d28d9' }, false)).status).toBe(401);
    expect((await send('PATCH', '/api/v1/settings', {})).status).toBe(422);
    expect((await send('PATCH', '/api/v1/settings', { adminColor: 'red' })).status).toBe(422);

    const patch = await send('PATCH', '/api/v1/settings', { adminColor: '#6d28d9' });
    expect(patch.status).toBe(200);

    const get = await send('GET', '/api/v1/settings');
    const json = (await get.json()) as {
      data: { adminColor: string; commentModeration: boolean; siteTagline: string; footerText: string; siteTitle: string };
    };
    expect(json.data.adminColor).toBe('#6d28d9');
    expect(json.data.commentModeration).toBe(false);
    expect(json.data.siteTagline).toBe('Keep me');
    expect(json.data.footerText).toBe('Keep footer');
    expect(json.data.siteTitle).toBe('Patch Site');
  });

  it('requireAltText is off by default, can be turned on, and every editor can read it', async () => {
    const before = (await (await send('GET', '/api/v1/settings')).json()) as { data: { requireAltText: boolean } };
    expect(before.data.requireAltText).toBe(false);

    expect((await send('PATCH', '/api/v1/settings', { requireAltText: 'yes' })).status).toBe(422);
    expect((await send('PATCH', '/api/v1/settings', { requireAltText: true })).status).toBe(200);

    // Public read: an editor without settings:manage must see that publishing will be blocked.
    const publicGet = (await (await send('GET', '/api/v1/settings', undefined, false)).json()) as {
      data: { requireAltText: boolean };
    };
    expect(publicGet.data.requireAltText).toBe(true);

    expect((await send('PATCH', '/api/v1/settings', { requireAltText: false })).status).toBe(200);
  });

  it('A14: the admin colour button sends only the colour and settings reload after sign-in', () => {
    const src = readFileSync(join(__dirname, '..', '..', 'src', 'admin', 'AdminApp.tsx'), 'utf8');
    const colour = src.slice(src.indexOf('const handleAdminColorChange'), src.indexOf('const handleSettingsUpdated'));
    expect(colour).toContain("method: 'PATCH'");
    expect(colour).toContain('JSON.stringify({ adminColor })');
    const login = src.slice(src.indexOf('const handleLoginSuccess'), src.indexOf('const handleLogout'));
    expect(login).toContain('loadSettings()');
  });

  it('170/171: hidden menus and layout-locked roles round-trip through GET settings', async () => {
    expect((await send('PATCH', '/api/v1/settings', { hiddenAdminMenus: 'widgets,media', layoutLockedRoles: 'author' })).status).toBe(200);
    const admin = (await (await send('GET', '/api/v1/settings')).json()) as {
      data: { hiddenAdminMenus: string; layoutLockedRoles: string };
    };
    expect(admin.data.hiddenAdminMenus).toBe('widgets,media');
    expect(admin.data.layoutLockedRoles).toBe('author');
    // Signed-out readers get the hidden-menu list (the menu needs it) but never the locked roles.
    const pub = (await (await send('GET', '/api/v1/settings', undefined, false)).json()) as {
      data: { hiddenAdminMenus: string; layoutLockedRoles: string };
    };
    expect(pub.data.hiddenAdminMenus).toBe('widgets,media');
    expect(pub.data.layoutLockedRoles).toBe('');
    expect((await send('PATCH', '/api/v1/settings', { hiddenAdminMenus: '', layoutLockedRoles: '' })).status).toBe(200);
  });
});
