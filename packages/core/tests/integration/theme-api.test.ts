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
import {
  getSite,
  getMenu,
  getPosts,
  getPost,
  search,
  getComments,
  renderWidgets,
  renderContent,
} from '../../src/server/theme-api.js';

describe('mayocms/theme data API', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  let postId = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const send = (method: string, path: string, body: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(cookie ? { Cookie: cookie } : {}) },
      body: JSON.stringify(body),
    });

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-theme-api-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    await send('POST', '/api/v1/setup/install', {
      siteTitle: 'Themes',
      tagline: 't',
      adminUsername: 'admin',
      adminEmail: 'admin@example.com',
      adminPassword: 'SuperSecret123!',
      databaseType: 'sqlite',
      branding: { brandName: 'Mayo', primaryColor: '#3b82f6' },
    });
    const login = await send('POST', '/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

    const ptRes = await (
      await send('POST', '/api/v1/schema/post-types', {
        slug: 'products',
        singularName: 'Product',
        pluralName: 'Products',
        hasArchive: true,
      })
    ).json() as { data: { postType: { id: string } } };

    const fieldRes = await send('POST', `/api/v1/schema/post-types/${ptRes.data.postType.id}/fields`, {
      fieldKey: 'price',
      fieldLabel: 'Price',
      fieldType: 'number',
    });
    expect(fieldRes.status).toBe(201);

    const catRes = await (
      await send('POST', '/api/v1/taxonomies/category/terms', { name: 'News', slug: 'news' })
    ).json() as { data: { term: { id: string } } };

    await send('POST', '/api/v1/content/page', {
      title: 'About Us',
      slug: 'about-us',
      status: 'published',
    });

    const postRes = await (
      await send('POST', '/api/v1/content/post', {
        title: 'Launch Day',
        slug: 'launch-day',
        status: 'published',
        termIds: [catRes.data.term.id],
        contentBlocks: [
          { type: 'paragraph', content: [{ type: 'text', text: 'Hello' }] },
          { type: 'rawHtml', attrs: { html: '<script>alert(1)</script><p>Safe</p>' } },
        ],
      })
    ).json() as { data: { post: { id: string } } };
    postId = postRes.data.post.id;

    await send('POST', '/api/v1/content/post', {
      title: 'Draft One',
      slug: 'draft-one',
      status: 'draft',
    });

    await send('POST', '/api/v1/content/products', {
      title: 'Ceramic Mug',
      slug: 'mug',
      status: 'published',
      customFields: { price: 12 },
    });

    await send('PUT', '/api/v1/menus/header', {
      items: [{ id: 'home', label: 'Home', type: 'custom', url: '/' }],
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

  it('exposes site, menus, posts, search, comments, and sanitised renderContent', async () => {
    expect(await getSite()).toMatchObject({ title: 'Themes', color: '#3b82f6' });
    expect((await getPosts({ type: 'products' }))[0]).toMatchObject({
      slug: 'mug',
      url: '/products/mug',
      fields: { price: 12 },
    });
    expect(await getPost('page', 'about-us')).toMatchObject({ url: '/about-us' });
    expect((await getPosts({ term: { taxonomy: 'category', slug: 'news' } })).map((p) => p.slug)).toEqual([
      'launch-day',
    ]);
    expect(await getPost('post', 'draft-one')).toBeNull();
    expect((await getPosts({ limit: 500 })).length).toBeLessThanOrEqual(100);

    const launchPost = await getPost('post', 'launch-day');
    expect(launchPost).not.toBeNull();
    expect(renderContent(launchPost!)).not.toContain('<script');
    expect(renderContent(launchPost!)).toContain('Hello');

    expect(await getMenu('header')).toEqual(
      expect.arrayContaining([expect.objectContaining({ label: 'Home', href: '/' })])
    );
    expect((await search('Launch')).map((p) => p.slug)).toContain('launch-day');
    expect(await getComments(postId)).toEqual([]);
  });

  it('the Recent posts widget lists posts, not pages or other content types', async () => {
    expect((await send('PUT', '/api/v1/widgets', { areas: { sidebar: [{ type: 'recent-posts', title: 'Recent posts', count: 5 }], footer: [] } })).status).toBe(200);
    const html = await renderWidgets('sidebar');
    expect(html).toContain('Launch Day');
    expect(html).not.toContain('About Us');
    expect(html).not.toContain('Ceramic Mug');
  });

  it('prints a form placed in the content', async () => {
    const form = await send('POST', '/api/v1/forms', { name: 'Visit', slug: 'visit', fields: [{ key: 'day', label: 'Which day?', type: 'date', required: true }] });
    expect(form.status).toBe(201);
    await send('POST', '/api/v1/content/post', { title: 'With form', slug: 'with-form', status: 'published', contentBlocks: [{ type: 'form', attrs: { formSlug: 'visit' } }] });
    const html = renderContent((await getPost('post', 'with-form'))!);
    expect(html).toMatch(/<form class="mayo-form" method="post"/);
    expect(html).toMatch(/type="date" name="day" required/);
  });

  it('tells a theme when comments are closed on one post', async () => {
    expect((await getPost('post', 'launch-day'))?.commentsOpen).toBe(true);
    expect((await send('PATCH', `/api/v1/content/post/${postId}`, { commentsOpen: false })).status).toBe(200);
    expect((await getPost('post', 'launch-day'))?.commentsOpen).toBe(false);
  });

  it('a parent category lists the posts of its child categories, once each, on its page and in its feed', async () => {
    const make = async (path: string, body: unknown) => (await (await send('POST', path, body)).json()) as { data: { term: { id: string } } };
    const parent = (await make('/api/v1/taxonomies/category/terms', { name: 'Garden', slug: 'garden' })).data.term.id;
    const child = (await make('/api/v1/taxonomies/category/terms', { name: 'Indoor', slug: 'indoor', parentId: parent })).data.term.id;
    // The empty archive is cached first: publishing into the child has to refresh it.
    expect(await (await fetch(`${baseUrl}/category/garden`)).text()).not.toContain('Water less');
    await make('/api/v1/content/post', { title: 'Water less', slug: 'water-less', status: 'published', termIds: [child] });
    await make('/api/v1/content/post', { title: 'In both', slug: 'in-both', status: 'published', termIds: [parent, child] });
    const titles = async (slug: string) => (await getPosts({ term: { taxonomy: 'category', slug } })).map((p) => p.title).sort();
    expect(await titles('garden')).toEqual(['In both', 'Water less']);
    expect(await titles('indoor')).toEqual(['In both', 'Water less']);
    expect(await (await fetch(`${baseUrl}/category/garden`)).text()).toContain('Water less');
    expect(await (await fetch(`${baseUrl}/category/garden/feed`)).text()).toContain('Water less');
  });
});
