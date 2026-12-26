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
import { setMailTransport, type MailMessage } from '../../src/server/services/email/mailer.js';

describe('Password-protected posts (CMS-VIS-001)', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  let adminCookie = '';
  const outbox: MailMessage[] = [];
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const send = (method: string, path: string, body?: unknown, cookie = adminCookie) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-pwpost-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    setMailTransport(async (m) => {
      outbox.push(m);
      return { sent: true };
    });
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    await send(
      'POST',
      '/api/v1/setup/install',
      {
        siteTitle: 'Members Site',
        tagline: 't',
        adminUsername: 'admin',
        adminEmail: 'admin@example.com',
        adminPassword: 'SuperSecret123!',
        databaseType: 'sqlite',
        branding: { brandName: 'Mayo', primaryColor: '#2563eb' },
      },
      ''
    );
    const login = await send('POST', '/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' }, '');
    adminCookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  });

  afterAll(() => {
    setMailTransport(null);
    server?.close();
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const create = (extra: Record<string, unknown>) =>
    send('POST', '/api/v1/content/post', { title: 'Secret', contentBlocks: [{ type: 'paragraph', content: [{ type: 'text', text: 'TOPSECRETBODY' }] }], status: 'published', ...extra });

  it('rejects password with public or members visibility, and password visibility without one (422)', async () => {
    expect((await create({ visibility: 'members', password: 'letmein1' })).status).toBe(422);
    expect((await create({ visibility: 'public', password: 'letmein1' })).status).toBe(422);
    expect((await create({ visibility: 'password' })).status).toBe(422);
  });

  it('hides the body until the right password, with 24h HttpOnly SameSite=Lax cookie, and limits wrong tries', async () => {
    const made = await create({ visibility: 'password', password: 'letmein1', excerpt: 'public teaser' });
    expect(made.status).toBe(201);
    const madeText = await made.text();
    expect(madeText).not.toContain('letmein1');
    expect(madeText).not.toContain('argon2');
    const post = (JSON.parse(madeText) as { data: { post: { id: string; slug: string } } }).data.post;

    const anon = await send('GET', `/api/v1/content/post/${post.id}`, undefined, '');
    const anonJson = await anon.text();
    expect(anonJson).not.toContain('TOPSECRETBODY');
    expect(anonJson).not.toContain('post_password_hash');
    expect(anonJson).not.toContain('postPasswordHash');
    // The author still reads it.
    expect(await (await send('GET', `/api/v1/content/post/${post.id}`)).text()).toContain('TOPSECRETBODY');

    for (let i = 0; i < 3; i++) {
      expect((await send('POST', `/api/v1/content/post/${post.id}/unlock`, { password: 'nope' }, '')).status).toBe(403);
    }
    const ok = await send('POST', `/api/v1/content/post/${post.id}/unlock`, { password: 'letmein1' }, '');
    expect(ok.status).toBe(200);
    const setCookie = ok.headers.get('set-cookie') ?? '';
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=Lax/i);
    expect(setCookie).toMatch(/Max-Age=86400/i);
    const unlockCookie = setCookie.split(';')[0] ?? '';

    const opened = await send('GET', `/api/v1/content/post/${post.id}`, undefined, unlockCookie);
    expect(await opened.text()).toContain('TOPSECRETBODY');
    // A cookie for another post, or a tampered one, opens nothing.
    const forged = unlockCookie.replace(/.$/, (c) => (c === 'a' ? 'b' : 'a'));
    expect(await (await send('GET', `/api/v1/content/post/${post.id}`, undefined, forged)).text()).not.toContain('TOPSECRETBODY');

    // 3 wrong tries so far (the right one does not count): the 4th and 5th wrong are allowed, the next is 429.
    expect((await send('POST', `/api/v1/content/post/${post.id}/unlock`, { password: 'nope' }, '')).status).toBe(403);
    expect((await send('POST', `/api/v1/content/post/${post.id}/unlock`, { password: 'nope' }, '')).status).toBe(403);
    expect((await send('POST', `/api/v1/content/post/${post.id}/unlock`, { password: 'nope' }, '')).status).toBe(429);

    // Changing the password locks the old cookie.
    expect((await send('PATCH', `/api/v1/content/post/${post.id}`, { password: 'another-pass' })).status).toBe(200);
    expect(await (await send('GET', `/api/v1/content/post/${post.id}`, undefined, unlockCookie)).text()).not.toContain('TOPSECRETBODY');
  });

  it('a plain form post (theme lock box) goes back to the page: wrong password -> ?pw=wrong, right one -> cookie', async () => {
    const made = await create({ visibility: 'password', password: 'formpass1' });
    const post = (JSON.parse(await made.text()) as { data: { post: { id: string; slug: string } } }).data.post;
    const form = (password: string) =>
      fetch(`${baseUrl}/api/v1/content/post/${post.id}/unlock`, {
        method: 'POST',
        redirect: 'manual',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: baseUrl, 'X-Forwarded-For': '10.9.9.9' },
        body: new URLSearchParams({ password, next: '/secret-page' }).toString(),
      });
    const bad = await form('wrong');
    expect(bad.status).toBe(303);
    expect(bad.headers.get('location')).toBe('/secret-page?pw=wrong');
    const good = await form('formpass1');
    expect(good.status).toBe(303);
    expect(good.headers.get('location')).toBe('/secret-page');
    expect(good.headers.get('set-cookie') ?? '').toMatch(/mayo_pw_/);
  });

  it('right passwords never lock readers out (readers behind one address)', async () => {
    const made = await create({ visibility: 'password', password: 'shared-pass' });
    const post = (JSON.parse(await made.text()) as { data: { post: { id: string } } }).data.post;
    for (let i = 0; i < 8; i++) {
      expect((await send('POST', `/api/v1/content/post/${post.id}/unlock`, { password: 'shared-pass' }, '')).status).toBe(200);
    }
  });

  it('the built-in theme shows a password form (not the body) on a protected post', async () => {
    const made = await create({ visibility: 'password', password: 'formpass2', title: 'Guarded page', contentBlocks: [{ type: 'paragraph', content: [{ type: 'text', text: 'HIDDENBODYTEXT' }] }] });
    const post = (JSON.parse(await made.text()) as { data: { post: { id: string; slug: string } } }).data.post;
    const res = await fetch(`${baseUrl}/post/${post.slug}?pw=wrong`, { signal: AbortSignal.timeout(90_000) });
    const html = await res.text();
    expect(res.headers.get('cache-control')).toContain('no-store');
    expect(html).not.toContain('HIDDENBODYTEXT');
    expect(html).toContain(`/api/v1/content/post/${post.id}/unlock`);
    expect(html).toContain('name="password"');
    expect(html).toContain('That password is not right.');
  }, 120_000);

  it('keeps protected posts out of search and shows only the excerpt in the feed', async () => {
    const made = await create({ visibility: 'password', password: 'letmein1', title: 'Zebrafinch guarded', excerpt: 'just a teaser' });
    expect(made.status).toBe(201);
    const search = await (await send('GET', '/api/v1/search?q=TOPSECRETBODY', undefined, '')).text();
    expect(search).not.toContain('Zebrafinch');
    const feed = await (await fetch(`${baseUrl}/feed.xml`)).text();
    expect(feed).not.toContain('TOPSECRETBODY');
  });

  it('the compatibility API gives no body for a protected post, in the list or on its own, until the owner asks for the edit view', async () => {
    const made = await create({ visibility: 'password', password: 'letmein1', title: 'Compat guarded', excerpt: 'compat teaser' });
    const post = ((await made.json()) as { data: { post: { id: string; slug: string } } }).data.post;
    const list = await (await fetch(`${baseUrl}/wp-json/wp/v2/posts?per_page=100`)).text();
    expect(list).toContain('Compat guarded');
    expect(list).not.toContain('TOPSECRETBODY');
    const wpIdRow = JSON.parse(list).find((p: { slug: string }) => p.slug === post.slug) as { id: number; content: { rendered: string; protected: boolean } };
    expect(wpIdRow.content).toEqual({ rendered: '', protected: true });
    const single = await (await fetch(`${baseUrl}/wp-json/wp/v2/posts/${wpIdRow.id}`)).text();
    expect(single).not.toContain('TOPSECRETBODY');
    // The signed-in owner still edits the text.
    const edit = await send('GET', `/wp-json/wp/v2/posts/${wpIdRow.id}?context=edit`);
    expect(await edit.text()).toContain('TOPSECRETBODY');
  });
});
