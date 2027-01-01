import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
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

describe('B4: members registration, email verification, profile, and members-only content (G12 + C20)', () => {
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
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-b4-'));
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

  it('blocks registration when registrationOpen is false, then allows sign-up, email verification, and profile updates when enabled', async () => {
    // Closed by default
    const closed = await send(
      'POST',
      '/api/v1/auth/register',
      {
        username: 'alice',
        email: 'alice@example.com',
        displayName: 'Alice',
        password: 'MemberPass123!',
      },
      ''
    );
    expect(closed.status).toBe(403);

    // Enable registrationOpen
    const enableRes = await send('PUT', '/api/v1/settings', {
      siteTitle: 'Members Site',
      siteTagline: 't',
      brandName: 'Mayo',
      primaryColor: '#2563eb',
      registrationOpen: true,
    });
    expect(enableRes.status).toBe(200);

    // Public /register and /login pages render 200
    expect((await fetch(`${baseUrl}/register`)).status).toBe(200);
    const login = await (await fetch(`${baseUrl}/login`)).text();
    expect(login).toContain('href="/admin/reset-password"');
    // A recovery code is 14 characters with its dashes; the box must take it.
    expect(Number(/id="login-code"[^>]*maxlength="(\d+)"/.exec(login)?.[1])).toBeGreaterThanOrEqual(14);
    expect((await fetch(`${baseUrl}/login`)).status).toBe(200);

    // Weak password rejected
    const weak = await send(
      'POST',
      '/api/v1/auth/register',
      {
        username: 'alice',
        email: 'alice@example.com',
        displayName: 'Alice',
        password: 'weak',
      },
      ''
    );
    expect(weak.status).toBe(400);

    // Honeypot filled -> does not create user
    const hp = await send(
      'POST',
      '/api/v1/auth/register',
      {
        username: 'botuser',
        email: 'bot@example.com',
        displayName: 'Bot',
        password: 'MemberPass123!',
        _hp: 'http://spam.example',
      },
      ''
    );
    expect(hp.status).toBe(200);
    expect(outbox.find((m) => m.to === 'bot@example.com')).toBeUndefined();

    // Valid sign-up -> pending subscriber + verification email
    const reg = await send(
      'POST',
      '/api/v1/auth/register',
      {
        username: 'alice',
        email: 'alice@example.com',
        displayName: 'Alice',
        password: 'MemberPass123!',
      },
      ''
    );
    expect(reg.status).toBe(201);
    // The verification mail is sent in the background (waiting for it would show which addresses already exist).
    const mail = await vi.waitFor(
      () => {
        const found = outbox.find((m) => m.to === 'alice@example.com');
        if (!found) throw new Error('verification mail not sent yet');
        return found;
      },
      { timeout: 5000, interval: 20 }
    );
    const tokenMatch = mail!.text.match(/token=([a-zA-Z0-9_-]+)/);
    expect(tokenMatch?.[1]).toBeTruthy();

    // Cannot log in before verifying email
    const preVerify = await send('POST', '/api/v1/auth/login', { email: 'alice', password: 'MemberPass123!' }, '');
    expect(preVerify.status).toBe(403);

    // Verify email
    const verifyRes = await send('POST', '/api/v1/auth/verify-email', { token: tokenMatch![1] }, '');
    expect(verifyRes.status).toBe(200);

    // Log in as alice
    const aliceLogin = await send('POST', '/api/v1/auth/login', { email: 'alice', password: 'MemberPass123!' }, '');
    expect(aliceLogin.status).toBe(200);
    const aliceCookie = (aliceLogin.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

    // /account renders 200 when signed in
    expect((await fetch(`${baseUrl}/account`, { headers: { Cookie: aliceCookie } })).status).toBe(200);

    // Update displayName & password via profile endpoint
    const profRes = await send(
      'PATCH',
      '/api/v1/auth/profile',
      {
        displayName: 'Alice Updated',
        currentPassword: 'MemberPass123!',
        newPassword: 'NewMemberPass456!',
      },
      aliceCookie
    );
    expect(profRes.status).toBe(200);

    // Can log in with new password
    const newLogin = await send('POST', '/api/v1/auth/login', { email: 'alice', password: 'NewMemberPass456!' }, '');
    expect(newLogin.status).toBe(200);

    // A public member is no editor: no media library, and no numbers about comments, people or the server.
    const newCookie = (newLogin.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    const asAlice = (path: string) => fetch(`${baseUrl}/api/v1${path}`, { headers: { Cookie: newCookie } });
    expect((await asAlice('/media')).status).toBe(403);
    const numbers = ((await (await asAlice('/tools/dashboard-stats')).json()) as { data: Record<string, unknown> }).data;
    expect(Object.keys(numbers).sort()).toEqual(['pages', 'posts']);
  });

  it('protects members-only posts on public pages and never leaks full content in search, sitemap, or REST APIs', async () => {
    const secretText = 'TOP_SECRET_MEMBER_ONLY_CONTENT_XYZ';
    const created = await send('POST', '/api/v1/content/post', {
      title: 'VIP Article',
      slug: 'vip-article',
      status: 'published',
      visibility: 'members',
      excerpt: 'Public teaser only.',
      contentBlocks: [{ type: 'paragraph', content: [{ type: 'text', text: secretText }] }],
    });
    expect(created.status).toBe(201);
    const postId = ((await created.json()) as { data: { post: { id: string } } }).data.post.id;

    // Visitor sees excerpt + Sign in to read, NOT secretText
    const anonHtml = await (await fetch(`${baseUrl}/post/vip-article`)).text();
    expect(anonHtml).toContain('Public teaser only.');
    expect(anonHtml).toContain('Sign in to read');
    expect(anonHtml).not.toContain(secretText);

    // Signed-in member sees full content
    const memberLogin = await send('POST', '/api/v1/auth/login', { email: 'alice', password: 'NewMemberPass456!' }, '');
    const memberCookie = (memberLogin.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    const memberHtml = await (await fetch(`${baseUrl}/post/vip-article`, { headers: { Cookie: memberCookie } })).text();
    expect(memberHtml).toContain(secretText);

    // Search API & HTML must not leak members-only content
    const searchApi = (await (await fetch(`${baseUrl}/api/v1/search?q=${secretText}`)).json()) as {
      data: { items: unknown[] };
    };
    expect(searchApi.data.items).toEqual([]);
    const searchHtml = await (await fetch(`${baseUrl}/search?q=${secretText}`)).text();
    expect(searchHtml).not.toContain('VIP Article');
    expect(searchHtml).not.toContain('/post/vip-article');

    // Sitemap must not list members-only URL
    const sitemap = await (await fetch(`${baseUrl}/sitemap.xml`)).text();
    expect(sitemap).not.toContain('/post/vip-article');

    // Public REST API & WP REST API must not leak members-only contentBlocks to unauthenticated callers
    const restSingle = (await (await send('GET', `/api/v1/content/post/${postId}`, undefined, '')).json()) as {
      data: { post: { contentBlocks: unknown[] } };
    };
    expect(restSingle.data.post.contentBlocks).toEqual([]);

    const wpRes = await fetch(`${baseUrl}/wp-json/wp/v2/posts`);
    const wpBody = await wpRes.text();
    expect(wpBody).not.toContain(secretText);
  });
});
