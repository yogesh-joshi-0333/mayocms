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
import { getEnvConfig } from '../../src/server/config/env.js';

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
);

describe('B9: MCP read-only analysis tools (AI2)', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const send = (method: string, path: string, body?: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  const callMcp = async (name: string, args: Record<string, unknown> = {}) => {
    const res = await send('POST', '/api/v1/mcp', {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args },
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      result?: { content?: Array<{ text: string }>; isError?: boolean };
      error?: { message: string };
    };
    expect(json.error).toBeUndefined();
    expect(json.result?.isError).not.toBe(true);
    return JSON.parse(json.result!.content![0]!.text) as Record<string, unknown>;
  };

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-b9-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    await send('POST', '/api/v1/setup/install', {
      siteTitle: 'MCP Audit',
      tagline: 't',
      adminUsername: 'admin',
      adminEmail: 'admin@example.com',
      adminPassword: 'SuperSecret123!',
      databaseType: 'sqlite',
      branding: { brandName: 'Mayo', primaryColor: '#2563eb' },
    });
    const login = await send('POST', '/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' });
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

  it('runs site_summary, seo_audit, unused_media, and broken_internal_links', async () => {
    // Upload two images: one used with alt text, one unused without alt text
    const upload = async (name: string, altText?: string) => {
      const form = new FormData();
      form.append('file', new Blob([TINY_PNG], { type: 'image/png' }), name);
      if (altText) form.append('altText', altText);
      const res = await fetch(`${baseUrl}/api/v1/media/upload`, {
        method: 'POST',
        headers: { Origin: baseUrl, Cookie: cookie },
        body: form,
      });
      return ((await res.json()) as { data: { id: string; url: string } }).data;
    };

    const usedMedia = await upload('used.png', 'Used image alt');
    const unusedMedia = await upload('unused.png');

    // Create two posts with duplicate titles, one missing SEO fields and containing a broken internal link
    await send('POST', '/api/v1/content/post', {
      title: 'Duplicate Title',
      slug: 'dup-1',
      status: 'published',
      featuredImageId: usedMedia.id,
      contentBlocks: [
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: 'Broken link',
              marks: [{ type: 'link', attrs: { href: '/post/does-not-exist' } }],
            },
          ],
        },
      ],
    });

    await send('POST', '/api/v1/content/post', {
      title: 'Duplicate Title',
      slug: 'dup-2',
      status: 'draft',
      seoTitle: 'Has SEO Title',
      seoDescription: 'Has SEO Desc',
      contentBlocks: [{ type: 'button', attrs: { label: 'Valid', url: '/post/dup-1', style: 'primary' } }],
    });

    // 1. site_summary
    const summary = await callMcp('site_summary');
    expect(summary.activeTheme).toBe('default');
    expect(summary.languages).toMatchObject({ defaultLocale: 'en' });
    expect((summary.counts as Array<{ postType: string; status: string; count: number }>).length).toBeGreaterThan(0);

    // 2. seo_audit
    const seo = await callMcp('seo_audit');
    expect((seo.missingSeoTitle as Array<{ slug: string }>).some((p) => p.slug === 'dup-1')).toBe(true);
    expect((seo.duplicateTitles as Array<{ title: string }>).some((d) => d.title === 'Duplicate Title')).toBe(true);
    expect((seo.imagesMissingAlt as Array<{ id: string }>).some((m) => m.id === unusedMedia.id)).toBe(true);

    // 3. unused_media
    const unused = await callMcp('unused_media');
    const unusedIds = (unused.items as Array<{ id: string }>).map((m) => m.id);
    expect(unusedIds).toContain(unusedMedia.id);
    expect(unusedIds).not.toContain(usedMedia.id);

    // 4. broken_internal_links
    const broken = await callMcp('broken_internal_links');
    const brokenHrefs = (broken.items as Array<{ href: string }>).map((b) => b.href);
    expect(brokenHrefs).toContain('/post/does-not-exist');
    expect(brokenHrefs).not.toContain('/post/dup-1');
  });
  it('unused_media counts files linked only from a menu as used', async () => {
    const form = new FormData();
    form.append('file', new Blob([TINY_PNG], { type: 'image/png' }), 'menu-only.png');
    const media = ((await (await fetch(`${baseUrl}/api/v1/media/upload`, {
      method: 'POST',
      headers: { Origin: baseUrl, Cookie: cookie },
      body: form,
    })).json()) as { data: { id: string; url: string } }).data;
    const menuRes = await send('POST', '/api/v1/menus', {
      name: 'Downloads',
      location: 'none',
      items: [{ id: 'm1', label: 'Brochure', type: 'custom', url: media.url }],
    });
    expect(menuRes.status).toBeLessThan(300);

    const unused = await callMcp('unused_media');
    expect((unused.items as Array<{ id: string }>).map((m) => m.id)).not.toContain(media.id);
  });
  it('broken_internal_links follows the public URL rules (bare slugs, locale prefixes, same-site absolute URLs)', async () => {
    await send('PUT', '/api/v1/settings/locales', { defaultLocale: 'en', supportedLocales: ['en', 'hi'] });
    await send('POST', '/api/v1/content/post', { title: 'Target', slug: 'link-target', status: 'published', contentBlocks: [] });
    const site = getEnvConfig().SITE_URL.replace(/\/+$/, '');
    const link = (href: string) => ({ type: 'text', text: href, marks: [{ type: 'link', attrs: { href } }] });
    const good = ['/link-target', '/post/link-target', '/hi/link-target', `${site}/link-target`, '/sitemap.xml', '/hi/'];
    const bad = ['/nope-404', `${site}/also-missing`, '/hi/missing-too'];
    await send('POST', '/api/v1/content/post', {
      title: 'Links',
      slug: 'link-source',
      status: 'published',
      contentBlocks: [{ type: 'paragraph', content: [...good, ...bad, 'https://elsewhere.example/x'].map(link) }],
    });

    const result = await callMcp('broken_internal_links');
    const hrefs = (result.items as Array<{ slug: string; href: string }>).filter((i) => i.slug === 'link-source').map((i) => i.href);
    expect(hrefs.sort()).toEqual([...bad].sort());
    expect(result.scannedPosts).toBeGreaterThan(0);
  });
});
