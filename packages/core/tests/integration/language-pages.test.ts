import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import sharp from 'sharp';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { publicRouteCache } from '../../src/server/services/cache/route-cache.js';

describe('public pages of the default theme', () => {
  let server: Server;
  let base: string;
  let dir: string;
  let headers: Record<string, string>;
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const api = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${base}/api/v1${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const json = (await res.json()) as { data: never; error?: { message: string } };
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${json.error?.message}`);
    return json.data as Record<string, { id: string; url: string }>;
  };
  const add = async (type: string, title: string, slug: string, locale: string, extra: object = {}) =>
    (await api('POST', `/content/${type}`, { title, slug, locale, status: 'published', ...extra })).post!.id;
  const page = async (path: string) => {
    const res = await fetch(base + path, { redirect: 'manual' });
    return { status: res.status, to: res.headers.get('location'), html: await res.text(), link: res.headers.get('link') };
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'mayo-lang-'));
    process.env.MAYO_SITE_DIR = dir;
    process.env.DATABASE_PATH = join(dir, 'data', 'mayo.db');
    resetLoginRateLimits();
    publicRouteCache.invalidateAll();
    server = createServer(await createApp({ logger: pino({ level: 'silent' }) }));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    headers = { 'Content-Type': 'application/json' };
    await api('POST', '/setup/install', { siteTitle: 'Bakery', adminUsername: 'boss', adminEmail: 'boss@test.local', adminPassword: 'Password123', databaseType: 'sqlite' });
    const login = await fetch(`${base}/api/v1/auth/login`, { method: 'POST', headers, body: JSON.stringify({ email: 'boss@test.local', password: 'Password123' }) });
    headers.Cookie = (login.headers.get('set-cookie') ?? '').split(';')[0]!;

    await api('PUT', '/settings/locales', { defaultLocale: 'en', supportedLocales: ['en', 'gu'] });
    const about = await add('page', 'Our story', 'our-story', 'en');
    await api('POST', `/content/page/${about}/translations/link`, { targetPostId: await add('page', 'અમારા વિશે', 'our-story-gu', 'gu') });
    const hello = await add('post', 'Hello', 'hello', 'en');
    await api('POST', `/content/post/${hello}/translations/link`, { targetPostId: await add('post', 'નમસ્તે', 'namaste', 'gu') });
    await add('page', 'Prices', 'prices', 'en');
    await api('POST', '/menus', {
      name: 'Main',
      location: 'header',
      items: [
        { id: 'a', label: 'Home', type: 'custom', url: '/' },
        { id: 'b', label: 'Our story', type: 'page', refId: about },
        { id: 'c', label: 'Blog', type: 'custom', url: '/post' },
        { id: 'd', label: 'Prices', type: 'custom', url: '/prices' },
        { id: 'e', label: 'Shop', type: 'custom', url: 'https://example.com/shop' },
      ],
    });
  });

  afterAll(async () => {
    closeDatabase();
    await new Promise((resolve) => server.close(resolve));
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it('/gu is the home page, with a menu and a switcher that keep the language', async () => {
    const { status, html } = await page('/gu');
    expect(status).toBe(200);
    expect(html).toMatch(/<html[^>]*lang="gu"/);
    expect(html).not.toContain('404');
    expect(html).toContain('નમસ્તે');
    const menu = html.slice(html.indexOf('Primary Navigation'), html.indexOf('</nav>'));
    expect([...menu.matchAll(/href="([^"]+)"/g)].map((m) => m[1])).toEqual(['/gu', '/gu/our-story', '/gu/post', '/prices', 'https://example.com/shop']);
    expect(menu).toContain('અમારા વિશે');
    expect(html).toContain('ગુજરાતી');
    expect(html).toContain('action="/gu/search"');
  });

  it('gives each translation one address', async () => {
    const gu = await page('/gu/our-story');
    expect(gu.status).toBe(200);
    expect(gu.html).toContain('અમારા વિશે');
    expect(gu.html).toMatch(/href="\/our-story"[^>]*hreflang="en"/);
    expect((await page('/our-story')).html).toMatch(/href="\/gu\/our-story"[^>]*hreflang="gu"/);
    expect((await page('/gu/our-story-gu')).to).toBe('/gu/our-story');
    expect((await page('/our-story-gu')).to).toBe('/gu/our-story');
    expect((await page('/post/namaste')).to).toBe('/gu/post/namaste');
    // No translation: the page in its own language.
    expect((await page('/gu/prices')).to).toBe('/prices');
    // An address the author chose stays.
    const own = '/gu/post/namaste';
    expect((await page('/gu/post/hello')).to).toBe(own);
    const post = await page(own);
    expect(post.status).toBe(200);
    expect(post.link).toContain(own);
    const sitemap = (await page('/sitemap.xml')).html;
    expect(sitemap).toContain('/gu/our-story<');
    expect(sitemap).not.toContain('our-story-gu');
  });

  it('shows the featured image on the post and in lists', async () => {
    const png = await sharp({ create: { width: 1200, height: 800, channels: 3, background: '#c33' } }).png().toBuffer();
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(png)], { type: 'image/png' }), 'bread.png');
    const up = (await (await fetch(`${base}/api/v1/media/upload`, { method: 'POST', headers: { Cookie: headers.Cookie! }, body: form })).json()) as { data: { asset?: { id: string }; id?: string } };
    const id = up.data.asset?.id ?? up.data.id!;
    await api('PATCH', `/media/${id}`, { altText: 'A loaf of bread' });
    await add('post', 'Bread', 'bread', 'en', { featuredImageId: id });
    expect((await page('/post/bread')).html).toMatch(new RegExp(`<img[^>]*class="ap-featured-img u-photo"[^>]*${id}[^>]*alt="A loaf of bread"[^>]*width="1200"`));
    for (const list of ['/', '/post']) expect((await page(list)).html).toMatch(new RegExp(`<img[^>]*class="ap-card-img u-photo"[^>]*${id}`));
  });

  it('latest posts in a widget are in the language of the page', async () => {
    await api('PUT', '/widgets', { sidebar: [], footer: [{ type: 'recent-posts', title: 'Latest', count: 5 }] });
    const latest = async (path: string) => {
      const { html } = await page(path);
      return html.slice(html.indexOf('mayo-widget-recent-posts')).split('</section>')[0]!;
    };
    expect(await latest('/gu')).toContain('નમસ્તે');
    expect(await latest('/gu')).not.toContain('Hello');
    expect(await latest('/our-story')).toContain('Hello');
    expect(await latest('/our-story')).not.toContain('નમસ્તે');
  });

  it('a language with no posts yet speaks to visitors, not to the site owner', async () => {
    await api('PUT', '/settings/locales', { defaultLocale: 'en', supportedLocales: ['en', 'gu', 'fr'] });
    const { status, html } = await page('/fr');
    expect(status).toBe(200);
    expect(html).toContain('Nothing is published here in this language yet');
    expect(html).not.toMatch(/write the first/);
    expect(html).toContain('Français');
  });
});
