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

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
);

describe('G17: conditional comment script (zero JS) and og:image / twitter:image', () => {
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
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-g17-'));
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
        siteTitle: 'ZeroJS',
        tagline: 't',
        adminUsername: 'admin',
        adminEmail: 'admin@example.com',
        adminPassword: 'SuperSecret123!',
        databaseType: 'sqlite',
        branding: { brandName: 'Mayo', primaryColor: '#2563eb', logoUrl: '/uploads/site-logo.png' },
      },
      false
    );
    const login = await send(
      'POST',
      '/api/v1/auth/login',
      { email: 'admin', password: 'SuperSecret123!' },
      false
    );
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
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

  it('omits comment form and non-JSON-LD scripts when comments are disabled', async () => {
    await send('POST', '/api/v1/content/post', {
      title: 'No JS Post',
      slug: 'no-js-post',
      status: 'published',
      contentBlocks: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hello' }] }],
    });

    // Comments enabled by default -> script and form present
    const onHtml = await (await fetch(`${baseUrl}/post/no-js-post`)).text();
    expect(onHtml).toContain('data-ap-comment-form');
    const nonJsonLdOn = [...onHtml.matchAll(/<script\b([^>]*)>/gi)].filter(
      (m) => !/type=["']application\/ld\+json["']/i.test(m[1] ?? '')
    );
    expect(nonJsonLdOn.length).toBeGreaterThan(0);

    // Disable comments -> no form, no <script> other than JSON-LD
    const disableRes = await send('PUT', '/api/v1/settings', {
      siteTitle: 'ZeroJS',
      siteTagline: 't',
      brandName: 'Mayo',
      primaryColor: '#2563eb',
      logoUrl: '/uploads/site-logo.png',
      commentsEnabled: false,
    });
    expect(disableRes.status).toBe(200);

    const offHtml = await (await fetch(`${baseUrl}/post/no-js-post`)).text();
    expect(offHtml).not.toContain('data-ap-comment-form');
    const nonJsonLdOff = [...offHtml.matchAll(/<script\b([^>]*)>/gi)].filter(
      (m) => !/type=["']application\/ld\+json["']/i.test(m[1] ?? '')
    );
    expect(nonJsonLdOff).toEqual([]);
  });

  it('renders absolute og:image and twitter:image from featured image or fallback site logo', async () => {
    // Post without featured image -> uses site logo (resolved to absolute URL)
    const logoHtml = await (await fetch(`${baseUrl}/post/no-js-post`)).text();
    const ogUrlMatch = logoHtml.match(/<meta property="og:url" content="([^"]+)"/);
    // The address search engines see comes from SITE_URL, one canonical link per page, the same in og:url.
    const canonical = logoHtml.match(/<link rel="canonical" href="([^"]+)"/)?.[1];
    expect(canonical).toMatch(/\/post\/no-js-post$/);
    expect(logoHtml.match(/rel="canonical"/g)).toHaveLength(1);
    expect(ogUrlMatch?.[1]).toBe(canonical);
    const pageOrigin = ogUrlMatch ? new URL(ogUrlMatch[1]!).origin : baseUrl;
    expect(logoHtml).toContain(`<meta property="og:image" content="${pageOrigin}/uploads/site-logo.png"`);
    expect(logoHtml).toContain(`<meta name="twitter:image" content="${pageOrigin}/uploads/site-logo.png"`);

    // Upload a media asset and attach as featured image
    const form = new FormData();
    form.append('file', new Blob([TINY_PNG], { type: 'image/png' }), 'hero.png');
    const uploadRes = await fetch(`${baseUrl}/api/v1/media/upload`, {
      method: 'POST',
      headers: { Origin: baseUrl, Cookie: cookie },
      body: form,
    });
    expect(uploadRes.status).toBe(201);
    const media = ((await uploadRes.json()) as { data: { id: string; url: string } }).data;

    await send('POST', '/api/v1/content/post', {
      title: 'Featured Post',
      slug: 'featured-post',
      status: 'published',
      featuredImageId: media.id,
      contentBlocks: [{ type: 'paragraph', content: [{ type: 'text', text: 'Pic' }] }],
    });

    const featuredHtml = await (await fetch(`${baseUrl}/post/featured-post`)).text();
    const expectedUrl = new URL(media.url, pageOrigin).href;
    expect(featuredHtml).toContain(`<meta property="og:image" content="${expectedUrl}"`);
    expect(featuredHtml).toContain(`<meta name="twitter:image" content="${expectedUrl}"`);
  });

  it('default SEO: article data with dates, robots.txt, and no indexing of search results or missing pages', async () => {
    const html = await (await fetch(`${baseUrl}/post/no-js-post`)).text();
    const ld = JSON.parse(html.match(/<script type="application\/ld\+json">([^<]+)<\/script>/)![1]!) as Record<string, unknown>;
    expect(ld['@type']).toBe('Article');
    expect(ld.dateModified).toBeTruthy();
    expect(ld.mainEntityOfPage).toMatchObject({ '@id': expect.stringMatching(/\/post\/no-js-post$/) });
    expect(html).toContain('<meta property="article:published_time"');
    expect(html).toContain('<meta property="article:modified_time"');

    const home = await (await fetch(`${baseUrl}/`)).text();
    expect(home).toContain('"SearchAction"');

    const robots = await (await fetch(`${baseUrl}/robots.txt`)).text();
    expect(robots).toContain('Disallow: /admin');
    expect(robots).toContain('Disallow: /api/');
    expect(robots).toMatch(/Sitemap: .+\/sitemap\.xml/);

    expect((await fetch(`${baseUrl}/search?q=hello`)).headers.get('x-robots-tag')).toMatch(/noindex/);
    const missing = await fetch(`${baseUrl}/no-such-page-anywhere`);
    expect(missing.status).toBe(404);
    expect(missing.headers.get('x-robots-tag')).toMatch(/noindex/);
    expect((await fetch(`${baseUrl}/post/no-js-post`)).headers.get('x-robots-tag')).toBeNull();
  });

  const SETTINGS = { siteTitle: 'ZeroJS', siteTagline: 't', brandName: 'Mayo', primaryColor: '#2563eb', logoUrl: '/uploads/site-logo.png', commentsEnabled: false };

  it('"Allow search engines to index this site" off: robots.txt disallows everything and pages say noindex', async () => {
    expect((await send('PUT', '/api/v1/settings', { ...SETTINGS, blogPublic: false })).status).toBe(200);
    try {
      const robots = await (await fetch(`${baseUrl}/robots.txt`)).text();
      expect(robots).toContain('Disallow: /\n');
      expect(robots).not.toContain('Sitemap:');
      expect((await fetch(`${baseUrl}/post/no-js-post`)).headers.get('x-robots-tag')).toBe('noindex, nofollow');
      expect((await fetch(`${baseUrl}/`)).headers.get('x-robots-tag')).toBe('noindex, nofollow');
    } finally {
      expect((await send('PUT', '/api/v1/settings', { ...SETTINGS, blogPublic: true })).status).toBe(200);
    }
    expect((await (await fetch(`${baseUrl}/robots.txt`)).text())).toContain('Sitemap:');
    expect((await fetch(`${baseUrl}/post/no-js-post`)).headers.get('x-robots-tag')).toBeNull();
  });
});

