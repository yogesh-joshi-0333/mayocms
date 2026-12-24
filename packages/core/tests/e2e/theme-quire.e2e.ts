import { cpSync, existsSync, mkdirSync, symlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test, expect, request, type APIRequestContext } from '@playwright/test';
import { expectAccessible } from './helpers';

// The free Quire documentation theme (free-themes/quire) installs into the site's themes folder like an
// upload, builds on activation, and renders home (search hero, "Browse the docs" cards, "Latest
// updates"), a docs page (breadcrumbs, "On this page" linked to heading anchors, sidebar with the current
// page marked, previous / next), an update (post), a category archive, search and 404 with one h1, its
// own stylesheet, no inline scripts and no serious axe violations (light and dark). The suite sets its own
// header menu (a "Guides" section with the two docs pages) and puts the site's menu back afterwards.

let api: APIRequestContext;

async function ok(res: Awaited<ReturnType<APIRequestContext['post']>>, what: string) {
  if (!res.ok()) throw new Error(`${what}: ${res.status()} ${await res.text()}`);
  return res.json();
}

const text = (t: string) => ({ type: 'paragraph', content: [{ type: 'text', text: t }] });
const heading = (t: string, level = 2) => ({ type: 'heading', attrs: { level }, content: [{ type: 'text', text: t }] });

const created: string[] = [];
let menuId = '';
let previousHeader: { id: string; name: string; items: unknown[] } | undefined;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  test.setTimeout(180_000);
  // Built Astro themes import `mayocms/theme` at runtime from the site folder's node_modules,
  // as in a create-mayo install; the temporary e2e site folder has none.
  const siteModules = join(dirname(process.env.MAYO_E2E_STATE!), 'node_modules');
  if (!existsSync(join(siteModules, 'mayocms'))) {
    mkdirSync(siteModules, { recursive: true });
    symlinkSync(resolve(import.meta.dirname, '..', '..'), join(siteModules, 'mayocms'), process.platform === 'win32' ? 'junction' : 'dir');
  }
  const baseURL = process.env.MAYO_E2E_URL!;
  api = await request.newContext({ baseURL, storageState: process.env.MAYO_E2E_STATE, extraHTTPHeaders: { Origin: baseURL } });
  const cat = (await ok(await api.post('/api/v1/taxonomies/category/terms', { data: { name: 'Quire releases', slug: 'quire-releases' } }), 'category')) as { data: { term: { id: string } } };
  const ids = [cat.data.term.id];
  await ok(await api.post('/api/v1/content/post', {
    data: { title: 'Quire release one', slug: 'quire-release-one', excerpt: 'First release.', status: 'published', publishedAt: new Date(Date.now() - 60_000).toISOString(), contentBlocks: [text('QUIRE-OLDER-BODY')], termIds: ids },
  }), 'older post');
  await ok(await api.post('/api/v1/content/post', {
    data: { title: 'Quire release two', slug: 'quire-release-two', excerpt: 'Faster search.', status: 'published', contentBlocks: [text('QUIRE-NEW-BODY')], termIds: ids },
  }), 'new post');
  for (const [title, slug, blocks] of [
    ['Quire install', 'quire-install', [text('QUIRE-INSTALL-BODY'), heading('Before you start'), text('You need Node.'), heading('On Windows', 3), text('Use PowerShell.'), heading('Steps'), text('Run the installer.')]],
    ['Quire usage', 'quire-usage', [text('QUIRE-USAGE-BODY')]],
  ] as const) {
    const res = (await ok(await api.post('/api/v1/content/page', { data: { title, slug, status: 'published', excerpt: `${title} guide.`, contentBlocks: blocks } }), slug)) as { data?: { post?: { id?: string } } };
    if (res.data?.post?.id) created.push(res.data.post.id);
  }

  // The sidebar is the header menu: one section with both docs pages (the site's own menu is put back afterwards).
  const menus = (await ok(await api.get('/api/v1/menus'), 'list menus')) as { data: { items: Array<{ id: string; name: string; location: string; items: unknown[] }> } };
  previousHeader = menus.data.items.find((m) => m.location === 'header');
  const menu = (await ok(await api.post('/api/v1/menus', {
    data: {
      name: 'Quire docs',
      location: 'header',
      items: [
        { id: 'guides', label: 'Guides', type: 'custom', url: '#' },
        { id: 'install', label: 'Quire install', type: 'custom', url: '/quire-install', parentId: 'guides' },
        { id: 'usage', label: 'Quire usage', type: 'custom', url: '/quire-usage', parentId: 'guides' },
      ],
    },
  }), 'header menu')) as { data: { id: string } };
  menuId = menu.data.id;

  cpSync(resolve(import.meta.dirname, '..', '..', '..', '..', 'free-themes', 'quire'), join(dirname(process.env.MAYO_E2E_STATE!), 'themes', 'quire'), { recursive: true });
  const themes = (await ok(await api.get('/api/v1/themes'), 'list themes')) as { data: Array<{ slug: string; type?: string }> | { items: Array<{ slug: string; type?: string }> } };
  const items = Array.isArray(themes.data) ? themes.data : themes.data.items;
  expect(items.find((t) => t.slug === 'quire')?.type).toBe('astro');
  await ok(await api.post('/api/v1/themes/quire/activate', { data: {} }), 'activate quire');
});

test.afterAll(async () => {
  for (const id of created) await api?.delete(`/api/v1/content/page/${id}`);
  if (menuId) await api?.delete(`/api/v1/menus/${menuId}`);
  if (previousHeader) await api?.put(`/api/v1/menus/${previousHeader.id}`, { data: { name: previousHeader.name, location: 'header', items: previousHeader.items } });
  await api?.post('/api/v1/themes/default/activate', { data: {} });
  await api?.dispose();
});

test.use({ storageState: { cookies: [], origins: [] } });

for (const [name, path, status, body] of [
  ['home', '/', 200, 'Quire release two'],
  ['page', '/quire-install', 200, 'QUIRE-INSTALL-BODY'],
  ['post', '/post/quire-release-one', 200, 'QUIRE-OLDER-BODY'],
  ['category', '/category/quire-releases', 200, 'Quire release one'],
  ['search', '/search?q=Quire', 200, 'Quire install'],
  ['404', '/no-such-page-quire', 404, 'This page is not here'],
] as const) {
  test(`Quire ${name} renders`, async ({ page }, testInfo) => {
    const res = await page.goto(path);
    expect(res?.status()).toBe(status);
    await expect(page.locator('main#main')).toContainText(body);
    await expect(page.locator('h1')).toHaveCount(1);
    await expect(page.locator('link[href="/quire/quire.css"]')).toHaveCount(1);
    expect(await page.locator('script:not([src]):not([type="application/ld+json"])').count(), 'inline scripts').toBe(0);
    await expectAccessible(page, testInfo);
  });
}

test('Quire front page shows the search hero, the docs cards and the updates', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.hero form[role="search"] input[name="q"]')).toHaveCount(1);
  await expect(page.locator('.browse h2')).toHaveText('Browse the docs');
  await expect(page.locator('.browse .section-card-title').first()).toHaveText('Guides');
  await expect(page.locator('#updates .row-title').first()).toHaveText('Quire release two');
  await expect(page.locator('.site-header a.bar-link')).toHaveAttribute('href', '/#updates');
});

test('Quire docs page has breadcrumbs, contents linked to anchors, the sidebar and previous / next', async ({ page }) => {
  await page.goto('/quire-install');
  await expect(page.locator('.crumbs [aria-current="page"]')).toHaveText('Quire install');
  await expect(page.locator('.toc a')).toHaveText(['Before you start', 'On Windows', 'Steps']);
  await expect(page.locator('.toc a').first()).toHaveAttribute('href', '#before-you-start');
  await expect(page.locator('.prose h2#before-you-start')).toHaveText('Before you start');
  await expect(page.locator('.prose h3#on-windows')).toHaveCount(1);
  await expect(page.locator('.docs-nav a[aria-current="page"]')).toHaveText('Quire install');
  await expect(page.locator('.docs-nav a', { hasText: 'Quire usage' })).toHaveAttribute('href', '/quire-usage');
  await expect(page.locator('.prev-next a[rel="next"]')).toContainText('Quire usage');
  await expect(page.locator('.doc-updated')).toContainText('Last updated');
  await page.goto('/quire-usage');
  await expect(page.locator('.prev-next a[rel="prev"]')).toContainText('Quire install');
  await expect(page.locator('.toc')).toHaveCount(0);
});

test('Quire update shows the date and the Updates breadcrumb', async ({ page }) => {
  await page.goto('/post/quire-release-one');
  await expect(page.locator('.crumbs a', { hasText: 'Updates' })).toHaveAttribute('href', '/#updates');
  await expect(page.locator('.doc-meta time')).toHaveCount(1);
});

test('Quire dark mode keeps readable colours', async ({ browser }, testInfo) => {
  const context = await browser.newContext({ colorScheme: 'dark' });
  const page = await context.newPage();
  await page.goto(`${process.env.MAYO_E2E_URL}/quire-install`);
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgb(17, 16, 24)');
  await expectAccessible(page, testInfo);
  await context.close();
});
