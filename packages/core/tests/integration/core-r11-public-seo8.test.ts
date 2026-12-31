import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';

// Round 11 public/SEO: WordPress plain-permalink aliases, the public paged comments read,
// search paging/suggestions with canonical paths, and the default theme's share/threaded
// comments with comment-count structured data.
describe('core r11 public/seo', () => {
  let server: Server;
  let baseUrl: string;
  let site: string;
  let cookie = '';
  const ids: Record<string, string> = {};
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const call = async (method: string, path: string, body?: unknown, auth = false) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      redirect: 'manual',
      headers: {
        Origin: baseUrl,
        ...(auth ? { Cookie: cookie } : {}),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json: Record<string, any> = {};
    try {
      json = JSON.parse(text) as Record<string, any>;
    } catch {
      /* HTML */
    }
    return { status: res.status, headers: res.headers, json, text };
  };

  beforeAll(async () => {
    site = mkdtempSync(join(tmpdir(), 'mayo-r11-'));
    process.env.MAYO_SITE_DIR = site;
    process.env.DATABASE_PATH = join(site, 'data', 'mayo.db');
    resetLoginRateLimits();
    resetRateLimiters();
    server = createServer(await createApp({ logger: pino({ level: 'silent' }) }));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const install = await call('POST', '/api/v1/setup/install', {
      siteTitle: 'R11', adminUsername: 'owner', adminEmail: 'owner@r11.test', adminPassword: 'Password123',
    });
    expect(install.status, JSON.stringify(install.json)).toBeLessThan(300);
    const login = await call('POST', '/api/v1/auth/login', { email: 'owner@r11.test', password: 'Password123' });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    expect(cookie, JSON.stringify(login.json)).not.toBe('');

    const mk = async (key: string, type: string, body: Record<string, unknown>) => {
      const created = await call('POST', `/api/v1/content/${type}`, body, true);
      expect(created.status, `${key}: ${JSON.stringify(created.json)}`).toBe(201);
      ids[key] = created.json.data.post.id as string;
    };
    await mk('hello', 'post', {
      title: 'Quokka guide', slug: 'quokka-guide', status: 'published',
      contentBlocks: [{ type: 'paragraph', content: [{ type: 'text', text: 'All about the quokka smile.' }] }],
    });
    await mk('second', 'post', {
      title: 'Quokka photos', slug: 'quokka-photos', status: 'published',
      contentBlocks: [{ type: 'paragraph', content: [{ type: 'text', text: 'More quokka pictures.' }] }],
    });
    await mk('about', 'page', { title: 'About us', slug: 'about-us', status: 'published' });
    await mk('draft', 'post', { title: 'Secret draft', slug: 'secret-draft', status: 'draft' });
    await mk('members', 'post', { title: 'Members quokka', slug: 'members-quokka', status: 'published', visibility: 'members' });

    // Three approved comments (the owner is privileged), one of them a reply; one pending.
    const c1 = await call('POST', '/api/v1/comments', { postId: ids.hello, authorName: 'Owner', authorEmail: 'owner@r11.test', content: 'First comment' }, true);
    expect(c1.status).toBe(201);
    ids.c1 = c1.json.data.id;
    const c2 = await call('POST', '/api/v1/comments', { postId: ids.hello, authorName: 'Owner', authorEmail: 'owner@r11.test', content: 'A reply', parentId: ids.c1 }, true);
    expect(c2.status, JSON.stringify(c2.json)).toBe(201);
    await call('POST', '/api/v1/comments', { postId: ids.hello, authorName: 'Owner', authorEmail: 'owner@r11.test', content: 'Third comment' }, true);
    const pending = await call('POST', '/api/v1/comments', { postId: ids.hello, authorName: 'Visitor', authorEmail: 'v@r11.test', content: 'Pending words' });
    expect(pending.json.data.status).toBe('pending');
  }, 120_000);

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    for (const [k, v] of [['MAYO_SITE_DIR', prev.site], ['DATABASE_PATH', prev.db]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(site, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('301s WordPress plain-permalink aliases to canonical addresses, keeping other parameters', async () => {
    const cases: Array<[string, string]> = [
      ['/?name=quokka-guide&utm_source=old', '/post/quokka-guide?utm_source=old'],
      ['/?pagename=about-us', '/about-us'],
      ['/?cat=news', '/category/news'],
      ['/?tag=hello-world', '/tag/hello-world'],
      ['/?author=owner', '/author/owner'],
      ['/?post_type=post', '/'],
    ];
    for (const [from, to] of cases) {
      const res = await call('GET', from);
      expect(res.status, from).toBe(301);
      expect(res.headers.get('location'), from).toBe(to);
    }
    // Draft/members slugs and numeric WordPress ids are never confirmed or guessed.
    for (const from of ['/?name=secret-draft', '/?name=members-quokka', '/?cat=12', '/?post_type=page']) {
      const res = await call('GET', from);
      expect(res.status, from).toBe(200);
    }
  });

  it('serves approved comments paged to visitors, with parents and no personal data', async () => {
    const page1 = await call('GET', `/api/v1/comments/public?postId=${ids.hello}&perPage=2&page=1`);
    expect(page1.status).toBe(200);
    expect(page1.json.data.total).toBe(3);
    expect(page1.json.data.totalPages).toBe(2);
    expect(page1.json.data.items).toHaveLength(2);
    expect(page1.json.data.items[1].parentId).toBe(ids.c1);
    expect(JSON.stringify(page1.json)).not.toContain('owner@r11.test');
    expect(JSON.stringify(page1.json)).not.toContain('Pending words');
    const page2 = await call('GET', `/api/v1/comments/public?postId=${ids.hello}&perPage=2&page=2`);
    expect(page2.json.data.items).toHaveLength(1);
    expect((await call('GET', '/api/v1/comments/public')).status).toBe(400);
    expect((await call('GET', `/api/v1/comments/public?postId=${ids.draft}`)).status).toBe(404);
    expect((await call('GET', `/api/v1/comments/public?postId=${ids.members}`)).status).toBe(404);
  });

  it('pages search with canonical paths and snippets, and suggests titles', async () => {
    const first = await call('GET', '/api/v1/search?q=quokka&limit=1');
    expect(first.status).toBe(200);
    expect(first.json.data.items).toHaveLength(1);
    expect(first.json.data.hasNextPage).toBe(true);
    expect(first.json.data.items[0].path).toMatch(/^\/post\/quokka-/);
    expect(JSON.stringify(first.json)).not.toContain('members-quokka');
    const second = await call('GET', '/api/v1/search?q=quokka&limit=1&offset=1');
    expect(second.json.data.items[0].id).not.toBe(first.json.data.items[0].id);
    const all = await call('GET', '/api/v1/search?q=quokka');
    expect(all.json.data.items.some((i: { snippet?: string }) => i.snippet?.includes('<mark>'))).toBe(true);
    const suggest = await call('GET', '/api/v1/search/suggest?q=quokka');
    expect(suggest.json.data.items.length).toBeGreaterThanOrEqual(2);
    expect(suggest.json.data.items[0]).toHaveProperty('path');
    expect((await call('GET', '/api/v1/search/suggest?q=q')).json.data.items).toEqual([]);
    expect((await call('GET', `/api/v1/search?q=${'x'.repeat(201)}`)).status).toBe(400);
  });

  it('prints share links, threaded comment anchors and comment-count JSON-LD on the post', async () => {
    const page = await call('GET', '/post/quokka-guide');
    expect(page.status).toBe(200);
    expect(page.text).toContain('https://wa.me/?text=');
    expect(page.text).toContain('id="comments"');
    expect(page.text).toContain(`id="comment-${ids.c1}"`);
    expect(page.text).toContain('data-ap-comment-reply=');
    expect(page.text).toContain('"commentCount":3');
    expect(page.text).toContain('#comments');
    expect(page.text).not.toContain('Pending words');
  });
});
