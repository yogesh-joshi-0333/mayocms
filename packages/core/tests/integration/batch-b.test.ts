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

describe('comment emails, translation links and hreflang tags (batch B)', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const outbox: MailMessage[] = [];
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const send = (method: string, path: string, body?: unknown, auth = true) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(auth && cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const waitFor = async (check: () => boolean) => {
    for (let i = 0; i < 50 && !check(); i++) await new Promise((r) => setTimeout(r, 20));
  };

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-batch-b-'));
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
    await send('POST', '/api/v1/setup/install', {
      siteTitle: 'Polyglot',
      tagline: 't',
      adminUsername: 'admin',
      adminEmail: 'admin@example.com',
      adminPassword: 'SuperSecret123!',
      databaseType: 'sqlite',
      branding: { brandName: 'Mayo', primaryColor: '#3b82f6' },
    });
    const login = await send('POST', '/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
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

  const json = async (r: Response) => (await r.json()) as { data: Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any

  it('emails the post author about a new comment, but not about their own', async () => {
    const created = await json(await send('POST', '/api/v1/content/post', { title: 'Comment me', slug: 'comment-me', status: 'published' }));
    const postId = created.data.post.id as string;
    outbox.length = 0;
    expect((await send('POST', '/api/v1/comments', { postId, authorName: 'Visitor', authorEmail: 'v@example.com', content: 'Nice post!' }, false)).status).toBe(201);
    await waitFor(() => outbox.length > 0);
    expect(outbox[0]).toMatchObject({ to: 'admin@example.com' });
    expect(outbox[0]!.subject).toContain('Comment me');
    expect(outbox[0]!.text).toContain('Nice post!');
    expect(outbox[0]!.text).toMatch(/waiting for your approval/i);
    expect(outbox[0]!.text).toMatch(/https?:\/\/\S+\/admin\/comments/);
    expect(outbox[0]!.replyTo).toBe('v@example.com');

    outbox.length = 0;
    await send('POST', '/api/v1/comments', { postId, authorName: 'Admin', authorEmail: 'admin@example.com', content: 'Thanks!' });
    await new Promise((r) => setTimeout(r, 200));
    expect(outbox).toHaveLength(0);
  });

  it('links translations as an editor, and pages carry hreflang tags and the right lang', async () => {
    expect((await send('PUT', '/api/v1/settings/locales', { defaultLocale: 'en', supportedLocales: ['en', 'fr'] })).status).toBe(200);
    const en = (await json(await send('POST', '/api/v1/content/page', { title: 'About', slug: 'about-us', status: 'published', locale: 'en' }))).data.post.id as string;
    const fr = (await json(await send('POST', '/api/v1/content/page', { title: 'À propos', slug: 'about-us-fr', status: 'published', locale: 'fr' }))).data.post.id as string;

    await send('POST', '/api/v1/users', { username: 'editor2', email: 'ed@example.com', displayName: 'Ed', password: 'Editor123!pass', roleId: 'editor' });
    const edLogin = await send('POST', '/api/v1/auth/login', { email: 'editor2', password: 'Editor123!pass' }, false);
    const edCookie = (edLogin.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    const link = await fetch(`${baseUrl}/api/v1/content/page/${en}/translations/link`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: edCookie },
      body: JSON.stringify({ targetPostId: fr }),
    });
    expect(link.status).toBe(200);

    const enHtml = await (await fetch(`${baseUrl}/about-us`)).text();
    expect(enHtml).toMatch(/<html[^>]*lang="en"/);
    expect(enHtml).toMatch(/<link[^>]*rel="alternate"[^>]*hreflang="fr"[^>]*href="[^"]*\/fr\/about-us"/);
    expect(enHtml).toMatch(/<link[^>]*rel="alternate"[^>]*hreflang="en"/);
    const frHtml = await (await fetch(`${baseUrl}/fr/about-us-fr`)).text();
    expect(frHtml).toMatch(/<html[^>]*lang="fr"/);
  });
});
