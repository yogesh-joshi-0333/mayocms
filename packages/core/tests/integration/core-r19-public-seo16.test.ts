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

describe('core r19 public/SEO16: AI signals, offline worker, discovery headers, aliases, feed rights', () => {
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
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-r19-seo16-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    await send(
      'POST',
      '/api/v1/setup/install',
      {
        siteTitle: 'Signal Site',
        tagline: 'Tea and posts',
        adminUsername: 'admin',
        adminEmail: 'admin@example.com',
        adminPassword: 'SuperSecret123!',
        databaseType: 'sqlite',
        branding: { brandName: 'Mayo', primaryColor: '#2563eb', logoUrl: '/uploads/site-logo.png' },
      },
      false
    );
    const login = await send('POST', '/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' }, false);
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0]!;
    await send('POST', '/api/v1/content/post', {
      title: 'Signal Post',
      slug: 'signal-post',
      status: 'published',
      excerpt: 'A short summary',
      contentBlocks: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hello signal' }] }],
    });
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

  it('states the AI-use preference in robots.txt, ai.txt and the page header', async () => {
    const robots = await (await fetch(`${baseUrl}/robots.txt`)).text();
    expect(robots).toContain('Content-Signal: search=yes, ai-input=yes, ai-train=yes');

    const ai = await fetch(`${baseUrl}/ai.txt`);
    expect(ai.status).toBe(200);
    expect(ai.headers.get('content-type')).toContain('text/plain');
    expect(ai.headers.get('x-robots-tag')).toContain('noindex');
    expect(await ai.text()).toContain('User-Agent: *\nAllow: /');

    const home = await fetch(`${baseUrl}/`);
    expect(home.headers.get('content-signal')).toBe('search=yes, ai-input=yes, ai-train=yes');
    expect(home.headers.get('no-vary-search')).toContain('key-order');
    expect(home.headers.get('no-vary-search')).toContain('"utm_source"');
    expect(home.headers.get('link')).toContain('</wp-json/>; rel="https://api.w.org/"');
    expect(home.headers.get('link')).toContain('rel="service-desc"');
  });

  it('serves the narrow service worker, its register script and the offline page', async () => {
    const worker = await fetch(`${baseUrl}/mayo-service-worker.js`);
    expect(worker.status).toBe(200);
    expect(worker.headers.get('content-type')).toContain('javascript');
    expect(worker.headers.get('service-worker-allowed')).toBe('/');
    expect(worker.headers.get('cache-control')).toContain('no-cache');
    const script = await worker.text();
    expect(script).toContain("'/offline'");
    expect(script).not.toContain('/uploads/');

    const register = await fetch(`${baseUrl}/mayo-sw-register.js`);
    expect(register.status).toBe(200);
    expect(await register.text()).toContain("register('/mayo-service-worker.js'");

    const offline = await fetch(`${baseUrl}/offline`);
    expect(offline.status).toBe(200);
    expect(offline.headers.get('x-robots-tag')).toContain('noindex');
    const html = await offline.text();
    expect(html).toContain('You are offline');
    expect(html).toContain('Signal Site');
  });

  it('keeps the page someone came from between sign-up and sign-in, and only a page of this site', async () => {
    const link = async (next: string) => /href="(\/login[^"]*)"/.exec((await (await fetch(`${baseUrl}/register?next=${encodeURIComponent(next)}`)).text()).replace(/<(header|footer)[\s\S]*?<\/\1>/g, ''))?.[1];
    expect(await link('/post/members-only')).toBe('/login?next=%2Fpost%2Fmembers-only');
    expect(await link('/\\evil.example')).toBe('/login');
  });

  it('answers the guessed sitemap, sign-in, admin and touch-icon addresses', async () => {
    for (const path of ['/wp-sitemap.xml', '/sitemap_index.xml', '/sitemap-index.xml']) {
      const res = await fetch(`${baseUrl}${path}`, { redirect: 'manual' });
      expect(res.status, path).toBe(301);
      expect(res.headers.get('location')).toBe('/sitemap.xml');
    }

    const login = await fetch(`${baseUrl}/wp-login.php?redirect_to=${encodeURIComponent('/account')}`, { redirect: 'manual' });
    expect(login.status).toBe(302);
    expect(login.headers.get('location')).toBe('/login?next=%2Faccount');

    const junk = await fetch(`${baseUrl}/wp-login.php?redirect_to=${encodeURIComponent('https://evil.example.com/')}`, {
      redirect: 'manual',
    });
    expect(junk.headers.get('location')).toBe('/login');

    const admin = await fetch(`${baseUrl}/wp-admin/edit.php?post=1`, { redirect: 'manual' });
    expect(admin.status).toBe(302);
    expect(admin.headers.get('location')).toBe('/admin');

    const icon = await fetch(`${baseUrl}/apple-touch-icon.png`, { redirect: 'manual' });
    expect(icon.status).toBe(302);
    expect(icon.headers.get('location')).toBe('/uploads/site-logo.png');
  });

  it('refuses XML-RPC plainly instead of answering a themed 404', async () => {
    const post = await fetch(`${baseUrl}/xmlrpc.php`, { method: 'POST', body: '<methodCall/>' });
    expect(post.status).toBe(405);
    expect(post.headers.get('allow')).toBe('OPTIONS');
    expect(await post.text()).toContain('XML-RPC is not supported');

    const options = await fetch(`${baseUrl}/xmlrpc.php`, { method: 'OPTIONS' });
    expect(options.status).toBe(204);
  });

  it('carries rights, syndication and comment pointers in the feeds', async () => {
    const rss = await (await fetch(`${baseUrl}/feed.xml`)).text();
    expect(rss).toContain('xmlns:sy="http://purl.org/rss/1.0/modules/sy/"');
    expect(rss).toMatch(/<copyright>Copyright \d{4} Signal Site<\/copyright>/);
    expect(rss).toContain('<sy:updatePeriod>hourly</sy:updatePeriod>');
    expect(rss).toContain('/post/signal-post#comments</comments>');

    const atom = await (await fetch(`${baseUrl}/feed.atom`)).text();
    expect(atom).toMatch(/<rights>Copyright \d{4} Signal Site<\/rights>/);
    expect(atom).toContain('<link rel="alternate" type="text/html"');

    const json = (await (await fetch(`${baseUrl}/author/admin/feed.json`)).json()) as {
      authors?: Array<{ name: string; url: string }>;
    };
    expect(json.authors?.[0]?.url).toMatch(/\/author\/admin$/);
    expect(json.authors?.[0]?.name).toBeTruthy();
  });

  it('prints Dublin Core in the post head and follows the AI switch when turned off', async () => {
    const html = await (await fetch(`${baseUrl}/post/signal-post`)).text();
    expect(html).toContain('<meta name="DC.title" content="Signal Post"');
    expect(html).toContain('<meta name="DC.publisher" content="Signal Site"');
    expect(html).toContain('<meta name="DC.identifier"');
    expect(html).toContain('<meta name="DC.type" content="Text"');

    const saved = await send('PUT', '/api/v1/settings', {
      siteTitle: 'Signal Site',
      siteTagline: 'Tea and posts',
      brandName: 'Mayo',
      primaryColor: '#2563eb',
      logoUrl: 'https://cdn.example.com/logo.png',
      aiCrawlersAllowed: false,
    });
    expect(saved.status).toBe(200);

    const robots = await (await fetch(`${baseUrl}/robots.txt`)).text();
    expect(robots).toContain('Content-Signal: search=yes, ai-input=no, ai-train=no');
    expect(robots).toContain('User-agent: GPTBot');
    expect(await (await fetch(`${baseUrl}/ai.txt`)).text()).toContain('Disallow: /');

    const home = await fetch(`${baseUrl}/`);
    expect(home.headers.get('content-signal')).toBe('search=yes, ai-input=no, ai-train=no');

    // The shared picture now lives on another host: the head warms that connection.
    const post = await (await fetch(`${baseUrl}/post/signal-post`)).text();
    expect(post).toContain('<link rel="preconnect" href="https://cdn.example.com"');
  });
});
