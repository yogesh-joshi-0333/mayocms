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

const SECRET = 'HTML_THEME_MEMBERS_SECRET_9';

describe('HTML-template themes lock members-only posts', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const send = (method: string, path: string, body?: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-members-html-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', {
      siteTitle: 'Html',
      tagline: 't',
      adminUsername: 'admin',
      adminEmail: 'admin@example.com',
      adminPassword: 'SuperSecret123!',
      databaseType: 'sqlite',
      branding: { brandName: 'Mayo', primaryColor: '#3b82f6' },
    });
    const login = await send('POST', '/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

    expect(
      (await send('POST', '/api/v1/content/post', {
        title: 'Club Notes',
        slug: 'club-notes',
        status: 'published',
        visibility: 'members',
        excerpt: 'Club teaser.',
        contentBlocks: [{ type: 'paragraph', content: [{ type: 'text', text: SECRET }] }],
      })).status
    ).toBe(201);

    const zip = new AdmZip();
    zip.addFile('plain/theme.json', Buffer.from(JSON.stringify({ slug: 'plain', name: 'Plain', version: '1.0.0', type: 'template' })));
    zip.addFile('plain/index.html', Buffer.from('<!doctype html><html><body><main>{{content}}</main></body></html>'));
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), 'plain.zip');
    expect((await fetch(`${baseUrl}/api/v1/themes/upload`, { method: 'POST', headers: { Cookie: cookie }, body: form })).status).toBe(201);
    expect((await fetch(`${baseUrl}/api/v1/themes/plain/activate`, { method: 'POST', headers: { Cookie: cookie } })).status).toBe(200);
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

  it('shows excerpt + sign-in link to visitors, full body to signed-in users, never cached', async () => {
    for (const path of ['/post/club-notes', '/club-notes']) {
      const anon = await fetch(`${baseUrl}${path}`);
      expect(anon.status).toBe(200);
      expect(anon.headers.get('cache-control')).toBe('private, no-store');
      const html = await anon.text();
      expect(html).not.toContain(SECRET);
      expect(html).toContain('Club teaser.');
      expect(html).toContain('Sign in to read');
      expect(html).toContain('/login');
      // A second anonymous hit must not come from the route cache either.
      expect((await fetch(`${baseUrl}${path}`)).headers.get('x-cache')).not.toBe('HIT');

      const member = await fetch(`${baseUrl}${path}`, { headers: { Cookie: cookie } });
      expect(member.headers.get('cache-control')).toBe('private, no-store');
      expect(await member.text()).toContain(SECRET);
    }
    // A bogus session cookie is not a member.
    const forged = await fetch(`${baseUrl}/post/club-notes`, { headers: { Cookie: 'mayo_session=not-a-real-session-token-xyz' } });
    expect(await forged.text()).not.toContain(SECRET);
  });

  it('prints a form placed in the content', async () => {
    const send = (path: string, body: unknown) =>
      fetch(`${baseUrl}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookie }, body: JSON.stringify(body) });
    expect((await send('/api/v1/forms', { name: 'Visit', slug: 'visit', fields: [{ key: 'agree', label: 'I agree', type: 'consent', required: true }] })).status).toBe(201);
    expect((await send('/api/v1/content/post', { title: 'Ask', slug: 'ask', status: 'published', contentBlocks: [{ type: 'form', attrs: { formSlug: 'visit' } }] })).status).toBe(201);
    expect(await (await fetch(`${baseUrl}/post/ask`)).text()).toMatch(/<form class="mayo-form"[\s\S]*type="checkbox"/);
  });
});
