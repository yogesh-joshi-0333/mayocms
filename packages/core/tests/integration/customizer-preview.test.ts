import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

const DRAFT_TITLE = 'Draft Title Zx91';

describe('C17: live theme customiser preview', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  let admin = '';
  let otherAdminSession = '';
  let editor = '';
  let menuId = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const send = (method: string, path: string, cookie: string, body?: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const login = async (email: string, password: string) =>
    ((await send('POST', '/api/v1/auth/login', '', { email, password })).headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  const page = async (path: string, cookie = '') => {
    const res = await fetch(`${baseUrl}${path}`, { headers: cookie ? { Cookie: cookie } : {} });
    return { res, html: await res.text() };
  };

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-customizer-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', '', {
      siteTitle: 'Live Title',
      tagline: 't',
      adminUsername: 'admin',
      adminEmail: 'admin@example.com',
      adminPassword: 'SuperSecret123!',
      databaseType: 'sqlite',
      branding: { brandName: 'Mayo', primaryColor: '#2563eb' },
    });
    admin = await login('admin', 'SuperSecret123!');
    otherAdminSession = await login('admin', 'SuperSecret123!');
    expect(otherAdminSession).not.toBe(admin);

    const created = await send('POST', '/api/v1/users', admin, {
      username: 'eddie',
      email: 'ed@example.com',
      password: 'EditorPass123!',
      displayName: 'Ed',
      roleId: 'editor',
    });
    expect(created.status).toBe(201);
    editor = await login('eddie', 'EditorPass123!');
    expect(editor).toBeTruthy();

    const menu = await send('POST', '/api/v1/menus', admin, {
      name: 'Draft Menu',
      location: 'none',
      items: [{ id: 'a', label: 'DraftMenuLink', type: 'custom', url: '/somewhere' }],
    });
    menuId = ((await menu.json()) as { data: { id: string } }).data.id;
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

  it('only settings managers can save a draft, and values are validated', async () => {
    expect((await send('PUT', '/api/v1/customizer/draft', '', { siteTitle: 'x' })).status).toBe(401);
    expect((await send('PUT', '/api/v1/customizer/draft', editor, { siteTitle: 'x' })).status).toBe(403);
    expect((await send('PUT', '/api/v1/customizer/draft', admin, { primaryColor: 'red' })).status).toBe(400);
    expect((await send('PUT', '/api/v1/customizer/draft', admin, { footerText: 'not allowed' })).status).toBe(400);
    expect((await send('PUT', '/api/v1/customizer/draft', admin, { headerMenuId: 'missing' })).status).toBe(400);
  });

  it('keeps a link or search inside the preview in the preview, and leaves every other visit alone', async () => {
    const open = (path: string, referer?: string) => fetch(`${baseUrl}${path}`, { redirect: 'manual', headers: { Cookie: admin, ...(referer ? { Referer: referer } : {}) } });
    const inside = await open('/search?q=rose', `${baseUrl}/?mayo_preview=1&v=5`);
    expect(inside.status).toBe(302);
    expect(inside.headers.get('location')).toBe('/search?q=rose&mayo_preview=1');
    expect(inside.headers.get('cache-control')).toContain('no-store');
    expect((await open('//evil.example/x', `${baseUrl}/?mayo_preview=1`)).headers.get('location')).toMatch(/^\/evil\.example\/x/); // never another site
    for (const referer of [undefined, `${baseUrl}/`, 'https://other.example/?mayo_preview=1', 'not an address']) expect((await open('/', referer)).status, String(referer)).toBe(200);
  });

  it('applies the draft only for the owning admin session with ?mayo_preview, never cached', async () => {
    // Warm the page cache with the live page first.
    await page('/');
    expect((await page('/')).res.headers.get('x-cache')).toBe('HIT');

    const put = await send('PUT', '/api/v1/customizer/draft', admin, {
      siteTitle: DRAFT_TITLE,
      primaryColor: '#ff0055',
      headerMenuId: menuId,
    });
    expect(put.status).toBe(200);

    const preview = await page('/?mayo_preview=1', admin);
    expect(preview.res.status).toBe(200);
    expect(preview.html).toContain(DRAFT_TITLE);
    expect(preview.html).toContain('#ff0055');
    expect(preview.html).toContain('DraftMenuLink');
    expect(preview.res.headers.get('cache-control')).toContain('no-store');
    expect(preview.res.headers.get('x-cache')).toBeNull();
    // The customiser frames this response; everything else stays unframeable.
    expect(preview.res.headers.get('content-security-policy')).toContain("frame-ancestors 'self'");
    expect((await page('/', admin)).res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");

    for (const [who, cookie] of [['anonymous', ''], ['other session', otherAdminSession], ['editor', editor]]) {
      const other = await page('/?mayo_preview=1', cookie);
      expect(other.html, who).not.toContain(DRAFT_TITLE);
      expect(other.html, who).toContain('Live Title');
      expect(other.res.headers.get('cache-control'), who).toContain('no-store');
      if (who !== 'other session') {
        expect(other.res.headers.get('content-security-policy'), who).toContain("frame-ancestors 'none'");
      }
    }
    // Without the preview flag even the owner sees the live site, and the cache holds no draft.
    expect((await page('/', admin)).html).not.toContain(DRAFT_TITLE);
    const anon = await page('/');
    expect(anon.html).not.toContain(DRAFT_TITLE);
    expect(anon.html).not.toContain('DraftMenuLink');
  });

  it('discard drops the draft without changing the site', async () => {
    expect((await send('DELETE', '/api/v1/customizer/draft', admin)).status).toBe(200);
    expect((await page('/?mayo_preview=1', admin)).html).not.toContain(DRAFT_TITLE);
    const settings = (await (await send('GET', '/api/v1/settings', admin)).json()) as { data: { siteTitle: string; primaryColor: string } };
    expect(settings.data.siteTitle).toBe('Live Title');
    expect(settings.data.primaryColor).toBe('#2563eb');
    expect((await send('POST', '/api/v1/customizer/publish', admin)).status).toBe(400);
  });

  it('applies the draft to HTML-template themes too', async () => {
    const zip = new AdmZip();
    zip.addFile('plain/theme.json', Buffer.from(JSON.stringify({ slug: 'plain', name: 'Plain', version: '1.0.0', type: 'template' })));
    zip.addFile('plain/index.html', Buffer.from('<!doctype html><html><body><h1>{{siteTitle}}</h1><i>{{primaryColor}}</i><nav>{{navigation}}</nav></body></html>'));
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), 'plain.zip');
    expect((await fetch(`${baseUrl}/api/v1/themes/upload`, { method: 'POST', headers: { Cookie: admin }, body: form })).status).toBe(201);
    expect((await fetch(`${baseUrl}/api/v1/themes/plain/activate`, { method: 'POST', headers: { Cookie: admin } })).status).toBe(200);
    try {
      await send('PUT', '/api/v1/customizer/draft', admin, { siteTitle: DRAFT_TITLE, primaryColor: '#ff0055', headerMenuId: menuId });
      const preview = (await page('/?mayo_preview=1', admin)).html;
      expect(preview).toContain(`<h1>${DRAFT_TITLE}</h1>`);
      expect(preview).toContain('#ff0055');
      expect(preview).toContain('DraftMenuLink');
      expect((await page('/?mayo_preview=1')).html).toContain('<h1>Live Title</h1>');
      await send('DELETE', '/api/v1/customizer/draft', admin);
    } finally {
      await fetch(`${baseUrl}/api/v1/themes/default/activate`, { method: 'POST', headers: { Cookie: admin } });
    }
  });

  it('publish saves the draft for everyone and clears it', async () => {
    await send('PUT', '/api/v1/customizer/draft', admin, {
      siteTitle: DRAFT_TITLE,
      siteTagline: 'New tagline',
      primaryColor: '#ff0055',
      headerMenuId: menuId,
    });
    expect((await send('POST', '/api/v1/customizer/publish', admin)).status).toBe(200);

    const anon = await page('/');
    expect(anon.html).toContain(DRAFT_TITLE);
    expect(anon.html).toContain('DraftMenuLink');
    const settings = (await (await send('GET', '/api/v1/settings', admin)).json()) as { data: { siteTitle: string; siteTagline: string; primaryColor: string } };
    expect(settings.data).toMatchObject({ siteTitle: DRAFT_TITLE, siteTagline: 'New tagline', primaryColor: '#ff0055' });
    const menus = (await (await send('GET', '/api/v1/menus', admin)).json()) as { data: { items: Array<{ id: string; location: string }> } };
    expect(menus.data.items.find((m) => m.id === menuId)?.location).toBe('header');
    const draft = (await (await send('GET', '/api/v1/customizer/draft', admin)).json()) as { data: { draft: unknown } };
    expect(draft.data.draft).toBeNull();
  });

  it('U92: corners and buttons are a fixed list, shown in the preview first and for everyone after publish', async () => {
    expect((await send('PUT', '/api/v1/customizer/draft', admin, { uiCorners: '8px}</style>' })).status).toBe(400);
    expect((await send('PUT', '/api/v1/customizer/draft', admin, { uiButtons: 'constructor' })).status).toBe(400);
    expect((await send('PUT', '/api/v1/customizer/draft', admin, { uiCorners: 'round', uiButtons: 'pill' })).status).toBe(200);
    const css = ':root{--mayo-radius:16px;--mayo-radius-button:999px}';
    expect((await page('/?mayo_preview=1', admin)).html).toContain(css);
    expect((await page('/')).html).not.toContain('mayo-ui-tokens');
    expect((await send('POST', '/api/v1/customizer/publish', admin)).status).toBe(200);
    expect((await page('/')).html).toContain(css);
    const saved = (await (await send('GET', '/api/v1/customizer/draft', admin)).json()) as { data: { saved: { uiCorners: string; uiButtons: string; uiSpacing: string; fontFamily: string } } };
    expect(saved.data.saved).toEqual({ uiCorners: 'round', uiButtons: 'pill', uiSpacing: 'normal', fontFamily: 'system' });
  });

  it('U92: spacing is a fixed list and becomes --mayo-space after publish', async () => {
    expect((await send('PUT', '/api/v1/customizer/draft', admin, { uiSpacing: '2;x' })).status).toBe(400);
    expect((await send('PUT', '/api/v1/customizer/draft', admin, { uiSpacing: 'roomy' })).status).toBe(200);
    expect((await page('/?mayo_preview=1', admin)).html).toContain('--mayo-space:1.3');
    expect((await send('POST', '/api/v1/customizer/publish', admin)).status).toBe(200);
    expect((await page('/')).html).toContain('--mayo-space:1.3');
  });

  it('U92: the font is a fixed list and is saved as the site font on publish', async () => {
    expect((await send('PUT', '/api/v1/customizer/draft', admin, { fontFamily: 'Comic Sans; }</style>' })).status).toBe(400);
    expect((await send('PUT', '/api/v1/customizer/draft', admin, { fontFamily: 'serif' })).status).toBe(200);
    expect((await send('POST', '/api/v1/customizer/publish', admin)).status).toBe(200);
    const saved = (await (await send('GET', '/api/v1/customizer/draft', admin)).json()) as { data: { saved: { fontFamily: string } } };
    expect(saved.data.saved.fontFamily).toBe('serif');
    const settings = (await (await send('GET', '/api/v1/settings', admin)).json()) as { data: { fontFamily: string } };
    expect(settings.data.fontFamily).toBe('serif');
  });
});
