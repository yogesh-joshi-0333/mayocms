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
import { getAdjacentPosts, getAuthors, getDateArchives, getRelatedPosts, getRouteSeo, resolveRoute } from '../../src/server/theme-api.js';

const para = (text: string) => [{ type: 'paragraph', content: [{ type: 'text', text }] }];

describe('date archives, adjacent/related, full-content feeds, aliases (r10)', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const ids: Record<string, string> = {};
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const send = (method: string, path: string, body?: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r10-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', { siteTitle: 'R10', adminUsername: 'admin', adminEmail: 'a@r10.test', adminPassword: 'Password123' });
    const login = await send('POST', '/api/v1/auth/login', { email: 'admin', password: 'Password123' });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0]!;
    const term = await send('POST', '/api/v1/taxonomies/category/terms', { name: 'News', slug: 'news' });
    const termId = ((await term.json()) as { data: { term: { id: string } } }).data.term.id;
    const posts = [
      { title: 'Old one', slug: 'old-one', publishedAt: '2025-03-10T10:00:00Z', termIds: [termId], contentBlocks: [{ type: 'paragraph', content: [{ type: 'text', text: 'zebrafish body ' }, { type: 'text', text: 'next', marks: [{ type: 'link', attrs: { href: '/post/new-one' } }] }] }] },
      { title: 'Members one', slug: 'members-one', publishedAt: '2025-03-15T10:00:00Z', termIds: [termId], visibility: 'members', contentBlocks: para('secret members body') },
      { title: 'Mid one', slug: 'mid-one', publishedAt: '2025-03-20T10:00:00Z', termIds: [termId], contentBlocks: para('mid body') },
      { title: 'New one', slug: 'new-one', publishedAt: '2025-04-02T10:00:00Z', contentBlocks: para('new body') },
      { title: 'Future one', slug: 'future-one', publishedAt: '2099-01-01T10:00:00Z', termIds: [termId], contentBlocks: para('future body') },
    ];
    for (const post of posts) {
      const res = await send('POST', '/api/v1/content/post', { status: 'published', ...post });
      expect(res.status, await res.clone().text()).toBe(201);
      const body = (await res.json()) as { data: { id?: string; post?: { id: string } } };
      ids[post.slug] = (body.data.id ?? body.data.post?.id) as string;
    }
  }, 120_000);

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('serves year/month/day date archives; an empty or impossible period is 404', async () => {
    const month = await resolveRoute(new URL('http://x/2025/03'));
    expect(month.kind).toBe('date');
    expect(month.archive?.pluralName).toBe('March 2025');
    expect(month.posts?.map((p) => p.slug)).toEqual(expect.arrayContaining(['old-one', 'mid-one']));
    expect(month.posts?.map((p) => p.slug)).not.toContain('new-one');
    // A members-only post lists as a locked teaser, its body stripped for a signed-out reader.
    const members = month.posts?.find((p) => p.slug === 'members-one');
    expect(members?.locked).toBe(true);
    expect(JSON.stringify(members?.contentBlocks)).not.toContain('secret members body');

    expect((await resolveRoute(new URL('http://x/2025'))).kind).toBe('date');
    expect((await resolveRoute(new URL('http://x/2025/03/10'))).posts?.map((p) => p.slug)).toEqual(['old-one']);
    expect((await resolveRoute(new URL('http://x/2025/02'))).status).toBe(404);
    expect((await resolveRoute(new URL('http://x/2025/13'))).status).toBe(404);

    const seo = await getRouteSeo(month, new URL('http://x/2025/03'));
    expect(seo.mayoBreadcrumbs?.map((c) => c.name)).toEqual(expect.arrayContaining(['2025', 'March 2025']));

    const html = await (await fetch(`${baseUrl}/2025/03`)).text();
    expect(html).toContain('March 2025');
    expect(html).toContain('Old one');

    expect(await getDateArchives()).toContainEqual(expect.objectContaining({ year: 2025, month: 3, path: '/2025/03' }));
    const authors = await getAuthors();
    expect(authors).toContainEqual(expect.objectContaining({ username: 'admin' }));
    expect(JSON.stringify(authors)).not.toContain('@r10.test');
  });

  it('adjacent and related point at public live posts only', async () => {
    const adjacent = await getAdjacentPosts(ids['mid-one']!);
    expect(adjacent.prev?.url).toBe('/post/old-one');
    expect(adjacent.next?.url).toBe('/post/new-one');
    const related = await getRelatedPosts(ids['mid-one']!, 3);
    expect(related[0]?.url).toBe('/post/old-one');
    expect(related.map((r) => r.url)).not.toContain('/post/members-one');
    expect(related.map((r) => r.url)).not.toContain('/post/future-one');
    expect(related.map((r) => r.url)).not.toContain('/post/mid-one');
  });

  it('feeds carry the full body with absolute addresses, never a locked body', async () => {
    const rss = await (await fetch(`${baseUrl}/feed.xml`)).text();
    expect(rss).toContain('<content:encoded>');
    expect(rss).toContain('zebrafish body');
    expect(rss).toMatch(/href="https?:\/\/[^"]+\/post\/new-one"/);
    expect(rss).toContain('<dc:creator>');
    expect(rss).toContain('<lastBuildDate>');
    expect(rss).not.toContain('secret members body');

    const json = (await (await fetch(`${baseUrl}/feed.json`)).json()) as { items: Array<Record<string, unknown>> };
    const old = json.items.find((i) => String(i.url).endsWith('/post/old-one'))!;
    expect(String(old.content_html)).toContain('zebrafish body');
    expect((old.authors as Array<{ url?: string }>)[0]?.url).toContain('/author/admin');
    expect(String(old.summary)).toContain('zebrafish');

    const atom = await (await fetch(`${baseUrl}/feed.atom`)).text();
    expect(atom).toContain('<content type="html">');
    expect(atom).toContain('/author/admin</uri>');
  });

  it('WordPress-shaped aliases 301 to the canonical feed/search; search pages', async () => {
    for (const [from, to] of [['/?feed=rss2', '/feed.xml'], ['/feed', '/feed.xml'], ['/?s=zebrafish', '/search?q=zebrafish']] as const) {
      const res = await fetch(`${baseUrl}${from}`, { redirect: 'manual' });
      expect(res.status, from).toBe(301);
      expect(res.headers.get('location')).toBe(to);
    }
    const viaS = await resolveRoute(new URL('http://x/search?s=zebrafish'));
    expect(viaS.kind).toBe('search');
    expect(viaS.posts?.map((p) => p.slug)).toContain('old-one');

    for (let n = 1; n <= 3; n++) {
      const res = await send('POST', '/api/v1/content/post', { title: `Pagingprobe ${n}`, slug: `pagingprobe-${n}`, status: 'published', contentBlocks: para('pagingprobe') });
      expect(res.status).toBe(201);
    }
    expect((await send('PATCH', '/api/v1/settings', { postsPerPage: 2 })).status).toBe(200);
    const first = await resolveRoute(new URL('http://x/search?q=pagingprobe'));
    expect(first.posts).toHaveLength(2);
    expect(first).toMatchObject({ page: 1, hasNextPage: true });
    const second = await resolveRoute(new URL('http://x/search?q=pagingprobe&page=2'));
    expect(second.posts).toHaveLength(1);
    expect(second).toMatchObject({ page: 2, hasNextPage: false });
    const seo = await getRouteSeo(first, new URL('http://x/search?q=pagingprobe'));
    expect(seo.mayoNext).toContain('/search?q=pagingprobe&page=2');
    expect(seo.mayoCanonical).toContain('/search?q=pagingprobe');
    expect((await send('PATCH', '/api/v1/settings', { postsPerPage: 10 })).status).toBe(200);
  });
});
