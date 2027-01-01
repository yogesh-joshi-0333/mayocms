import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { getDesignLayout } from '../../src/server/theme-api.js';
import { widgetHtml } from '../../src/server/services/content/design-layout.js';
import { publicRouteCache } from '../../src/server/services/cache/route-cache.js';

// Visual editor Theme Builder: one design for all posts of a type, a post's own design overrides it,
// widgets are filled with real data, and everything is sanitised and scoped.
describe('visual design layouts (Theme Builder)', () => {
  let server: Server;
  let baseUrl: string;
  let siteDir: string;
  const cookies: Record<string, string> = {};
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const call = async (who: string, method: string, path: string, body?: unknown) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { Cookie: cookies[who] ?? '', Origin: baseUrl, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, json: (await res.json().catch(() => null)) as { data?: any } | null };
  };
  const login = async (who: string, email: string, password: string) => {
    const res = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ email, password }),
    });
    cookies[who] = (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  };
  const page = async (path: string) => {
    publicRouteCache.invalidateAll();
    return (await fetch(`${baseUrl}${path}`)).text();
  };

  const TEMPLATE = {
    enabled: true,
    html: '<section><p class="tpl">ALL-POSTS-TEMPLATE</p><h1 data-mayo-widget="post-title"></h1><span data-mayo-widget="post-author"></span><div data-mayo-widget="post-content"></div><script>alert(1)</script><a href="javascript:alert(1)">x</a></section>',
    css: 'body { background: black } h1 { color: red }',
    project: null,
  };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-design-layout-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetLoginRateLimits();
    publicRouteCache.invalidateAll();
    server = createServer(await createApp({ logger: pino({ level: 'silent' }) }));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('no port');
    baseUrl = `http://127.0.0.1:${addr.port}`;
    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ siteTitle: 'Design', adminUsername: 'owner', adminEmail: 'owner@design.test', adminPassword: 'Password123' }),
    });
    await login('owner', 'owner@design.test', 'Password123');
    expect((await call('owner', 'POST', '/api/v1/users', { username: 'writer', email: 'writer@design.test', displayName: 'writer', password: 'Password123!', roleId: 'author' })).status).toBe(201);
    await login('writer', 'writer@design.test', 'Password123!');
    const text = (t: string) => ({ type: 'paragraph', content: [{ type: 'text', text: t }] });
    for (const [slug, body] of [['first-post', 'FIRST-BODY'], ['second-post', 'SECOND-BODY']]) {
      expect((await call('owner', 'POST', '/api/v1/content/post', { title: `Title ${slug}`, slug, status: 'published', contentBlocks: [text(body!)] })).status).toBe(201);
    }
  });

  afterAll(async () => {
    closeDatabase();
    resetLoginRateLimits();
    publicRouteCache.invalidateAll();
    await new Promise<void>((r, j) => server.close((e) => (e ? j(e) : r())));
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('applies the post template to every post, with real widget values, cleaned and scoped', async () => {
    expect((await call('owner', 'PUT', '/api/v1/design/templates/post', TEMPLATE)).status).toBe(200);
    for (const [slug, body] of [['first-post', 'FIRST-BODY'], ['second-post', 'SECOND-BODY']]) {
      const html = await page(`/post/${slug}`);
      expect(html).toContain('ALL-POSTS-TEMPLATE');
      expect(html).toContain(`<h1 data-mayo-widget="post-title">Title ${slug}</h1>`);
      expect(html).toContain(body);
      expect(html).not.toContain('alert(1)');
      expect(html).toContain('.mayo-design-tpl-post { background: black }');
      expect(html).not.toMatch(/(^|[\s}])body\s*\{\s*background/);
    }
  });

  it("gives one post its own design that overrides the template; others keep the template", async () => {
    const list = await call('owner', 'GET', '/api/v1/content/post?limit=10');
    const first = (list.json?.data.items as Array<{ id: string; slug: string; contentBlocks: unknown[] }>).find((p) => p.slug === 'first-post')!;
    const own = { type: 'design', attrs: { id: 'own1', layout: 'full', html: '<p>ONLY-THIS-POST</p><div data-mayo-widget="post-content"></div>', css: '' } };
    const full = await call('owner', 'GET', `/api/v1/content/post/${first.id}`);
    const blocks = [...(full.json?.data.post.contentBlocks as unknown[]), own];
    expect((await call('owner', 'PATCH', `/api/v1/content/post/${first.id}`, { contentBlocks: blocks })).status).toBe(200);
    const one = await page('/post/first-post');
    expect(one).toContain('ONLY-THIS-POST');
    expect(one).toContain('FIRST-BODY');
    expect(one).not.toContain('ALL-POSTS-TEMPLATE');
    expect(await page('/post/second-post')).toContain('ALL-POSTS-TEMPLATE');
  });

  it('switching the template off brings back the theme layout', async () => {
    expect((await call('owner', 'PUT', '/api/v1/design/templates/post', { ...TEMPLATE, enabled: false })).status).toBe(200);
    const html = await page('/post/second-post');
    expect(html).not.toContain('ALL-POSTS-TEMPLATE');
    expect(html).toContain('SECOND-BODY');
  });

  it('only admins manage templates; the editor preview shows real values', async () => {
    expect((await call('writer', 'PUT', '/api/v1/design/templates/post', TEMPLATE)).status).toBe(403);
    expect((await call('writer', 'GET', '/api/v1/design/templates/post')).status).toBe(403);
    expect((await call('owner', 'PUT', '/api/v1/design/templates/BAD TYPE', TEMPLATE)).status).toBe(400);
    const preview = await call('owner', 'GET', '/api/v1/design/preview/post');
    expect(preview.status).toBe(200);
    expect(preview.json?.data.widgets['post-title']).toMatch(/^Title /);
    expect(preview.json?.data.widgets['site-title']).toBe('Design');
  });

  it('replaces the site header, footer and blog archive with Theme Builder designs, and back', async () => {
    const put = (key: string, html: string, enabled = true) => call('owner', 'PUT', `/api/v1/design/templates/${key}`, { enabled, html, css: '', project: null });
    expect((await put('_header', '<header><p>HDR-DESIGN</p><nav data-mayo-widget="site-menu"></nav></header>')).status).toBe(200);
    expect((await put('_footer', '<footer><p>FTR-DESIGN</p><p data-mayo-widget="site-title"></p></footer>')).status).toBe(200);
    expect((await put('_archive', '<section><h1 data-mayo-widget="archive-title"></h1><div data-mayo-widget="posts-grid"></div></section>')).status).toBe(200);
    const home = await page('/');
    expect(home).toContain('HDR-DESIGN');
    expect(home).toContain('FTR-DESIGN');
    expect(home).toContain('<p data-mayo-widget="site-title">Design</p>');
    const archive = await page('/post');
    expect(archive).toContain('class="mayo-card"');
    // The cards exist only on the live page, so their look cannot come from the editor's export.
    expect(archive).toContain(':where(.mayo-card)');
    expect(archive).toContain('Title second-post');
    for (const key of ['_header', '_footer', '_archive']) expect((await put(key, '', false)).status).toBe(200);
    expect(await page('/')).not.toContain('HDR-DESIGN');
  });

  it('the designed menu shows sub-pages, closed until opened', () => {
    const ctx = { menu: [{ label: 'About <us>', href: '/about', children: [{ label: 'Team', href: '/team' }] }, { label: 'Blog', href: '/post' }] };
    const html = widgetHtml('site-menu', ctx as unknown as Parameters<typeof widgetHtml>[1]);
    expect(html).toBe('<details class="mayo-submenu"><summary>About &lt;us&gt;</summary><a href="/about">About &lt;us&gt;</a><a href="/team">Team</a></details> <a href="/post">Blog</a>');
  });

  it('widget areas: a sidebar and a band below a post show when on, and leave no gap when off', async () => {
    const put = (key: string, html: string, enabled = true) => call('owner', 'PUT', `/api/v1/design/templates/${key}`, { enabled, html, css: '', project: null });
    expect((await put('_sidebar', '<aside><p>SIDEBAR-AREA</p></aside>')).status).toBe(200);
    expect((await put('_after-post', '<section><p>AFTER-POST-AREA</p></section>')).status).toBe(200);
    const post = await page('/post/first-post');
    expect(post).toContain('SIDEBAR-AREA');
    expect(post).toContain('AFTER-POST-AREA');
    expect(await page('/')).toContain('SIDEBAR-AREA');
    expect(await page('/')).not.toContain('AFTER-POST-AREA');
    for (const key of ['_sidebar', '_after-post']) expect((await put(key, '', false)).status).toBe(200);
    const off = await page('/post/first-post');
    expect(off).not.toContain('SIDEBAR-AREA');
    expect(off).not.toContain('AFTER-POST-AREA');
    expect(off).not.toContain('<aside class="ap-sidebar"');
    expect(off).not.toContain('class="ap-after-post"');
  });

  it('"Keep reading" leaves out the post that is open, and blocks keep their links and their own look', async () => {
    const words = (text: string, href: string) => [{ type: 'text', text: 'See ' }, { type: 'text', text, marks: [{ type: 'link', attrs: { href } }] }];
    const contentBlocks = [
      { type: 'heading', attrs: { level: 2 }, content: words('the prices', '/prices') },
      { type: 'callout', attrs: { variant: 'warning', title: 'Mind the step' }, content: words('the map', '/map') },
      { type: 'hero', attrs: { title: 'Welcome', subtitle: '', ctaLabel: 'Go', ctaUrl: '/go' } },
      { type: 'gallery', attrs: { images: [{ url: '/uploads/a.png', alt: 'a' }] } },
    ];
    expect((await call('owner', 'POST', '/api/v1/content/post', { title: 'Open now', slug: 'open-now', status: 'published', contentBlocks })).status).toBe(201);
    const html = '<section><h2>Keep reading</h2><div data-mayo-widget="recent-posts"></div></section>';
    expect((await call('owner', 'PUT', '/api/v1/design/templates/_after-post', { enabled: true, html, css: '', project: null })).status).toBe(200);
    const list = (body: string) => body.slice(body.indexOf('Keep reading')).split('</ul>')[0];
    const open = await page('/post/open-now');
    expect(list(open)).toContain('/post/first-post');
    expect(list(open)).not.toContain('/post/open-now');
    expect(list(await page('/post/first-post'))).toContain('/post/open-now');

    expect(open).toMatch(/<h2[^>]*class="ap-heading"[^>]*>See <a href="\/prices"/);
    expect(open).toMatch(/ap-callout-warning[\s\S]*Mind the step[\s\S]*See <a href="\/map"/);
    const css = (await Promise.all([...open.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map((m) => page(m[1]!)))).join('');
    for (const name of ['ap-heading', 'ap-hero', 'ap-gallery', 'ap-callout']) {
      expect(open).toContain(`class="${name}`);
      expect(css + open).toMatch(new RegExp(`\\.${name}[ ,{]`));
    }
    await call('owner', 'PUT', '/api/v1/design/templates/_after-post', { enabled: false, html: '', css: '', project: null });
  });

  it('plugin pages (cart, product, course) have their own template that wins over the page template (U92)', async () => {
    const put = (key: string, html: string, enabled = true) => call('owner', 'PUT', `/api/v1/design/templates/${key}`, { enabled, html, css: '', project: null });
    const cartPost = { id: 'v1', postTypeSlug: 'page', title: 'Cart', contentBlocks: [{ type: 'pluginForm', attrs: { view: { type: 'cart' } } }] } as never;
    const plainPost = { id: 'v2', postTypeSlug: 'page', title: 'About', contentBlocks: [] } as never;
    expect((await put('page', '<section><p>PAGE-TPL</p><div data-mayo-widget="post-content"></div></section>')).status).toBe(200);
    expect((await put('_view-cart', '<section><p>CART-VIEW-TPL</p><div data-mayo-widget="post-content"></div></section>')).status).toBe(200);
    expect(await getDesignLayout(cartPost)).toContain('CART-VIEW-TPL');
    expect(await getDesignLayout(cartPost)).not.toContain('PAGE-TPL');
    // Other pages and other views keep the page template.
    expect(await getDesignLayout(plainPost)).toContain('PAGE-TPL');
    const coursePost = { id: 'v3', postTypeSlug: 'page', title: 'Course', contentBlocks: [{ type: 'pluginForm', attrs: { view: { type: 'course' } } }] } as never;
    expect(await getDesignLayout(coursePost)).toContain('PAGE-TPL');
    // Off: back to the page template.
    expect((await put('_view-cart', '', false)).status).toBe(200);
    expect(await getDesignLayout(cartPost)).toContain('PAGE-TPL');
    expect((await put('page', '', false)).status).toBe(200);
  });

  it("the editor preview never shows another user's draft to an author", async () => {
    const draft = await call('owner', 'POST', '/api/v1/content/post', { title: 'OWNER-SECRET-DRAFT', slug: 'owner-draft', status: 'draft', contentBlocks: [] });
    expect(draft.status).toBe(201);
    const id = draft.json?.data.post.id as string;
    const asWriter = await call('writer', 'GET', `/api/v1/design/preview/post?id=${id}`);
    expect(asWriter.status).toBe(200);
    expect(JSON.stringify(asWriter.json)).not.toContain('OWNER-SECRET-DRAFT');
    const asOwner = await call('owner', 'GET', `/api/v1/design/preview/post?id=${id}`);
    expect(JSON.stringify(asOwner.json)).toContain('OWNER-SECRET-DRAFT');
    // The content API's single-post read follows the same rule (no reading other people's drafts by id).
    expect((await call('writer', 'GET', `/api/v1/content/post/${id}`)).status).toBe(403);
    expect((await call('owner', 'GET', `/api/v1/content/post/${id}`)).status).toBe(200);
  });

  it('a page template keeps the contact form (U32)', async () => {
    const PAGE_TPL = { enabled: true, html: '<section><h1 data-mayo-widget="post-title"></h1><div data-mayo-widget="post-content"></div></section>', css: '', project: null };
    const before = await page('/contact');
    expect(before).toContain('name="message"');
    expect((await call('owner', 'PUT', '/api/v1/design/templates/page', PAGE_TPL)).status).toBe(200);
    const withTemplate = await page('/contact');
    expect(withTemplate).toContain('mayo-designed');
    expect(withTemplate).toContain('name="message"');
    // Themes that print the content as HTML (free and compiled themes) keep the form too.
    const html = await getDesignLayout({ id: 'p1', postTypeSlug: 'page', title: 'Contact', contentBlocks: [{ type: 'form', attrs: { formSlug: 'contact-us' } }] } as never);
    expect(html).toContain('name="message"');
    expect((await call('owner', 'PUT', '/api/v1/design/templates/page', { ...PAGE_TPL, enabled: false })).status).toBe(200);
  });
});
