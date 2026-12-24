import { cpSync, existsSync, mkdirSync, symlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test, expect, request, type APIRequestContext } from '@playwright/test';
import { expectAccessible } from './helpers';

// The free Folio portfolio theme (free-themes/folio) installs into the site's themes folder like an
// upload, builds on activation, and renders home (introduction, type filters, work grid), a project
// (facts and "More work"), a page, a category archive, search and 404 with one h1, its own stylesheet,
// no inline scripts and no serious axe violations (light and dark).

let api: APIRequestContext;

async function ok(res: Awaited<ReturnType<APIRequestContext['post']>>, what: string) {
  if (!res.ok()) throw new Error(`${what}: ${res.status()} ${await res.text()}`);
  return res.json();
}

const text = (t: string) => ({ type: 'paragraph', content: [{ type: 'text', text: t }] });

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
  const type = (await ok(await api.post('/api/v1/taxonomies/category/terms', { data: { name: 'Folio branding', slug: 'folio-branding' } }), 'category')) as { data: { term: { id: string } } };
  const ids = [type.data.term.id];
  await ok(await api.post('/api/v1/content/post', {
    data: { title: 'Folio older project', slug: 'folio-older-project', excerpt: 'The first project.', status: 'published', publishedAt: new Date(Date.now() - 60_000).toISOString(), contentBlocks: [text('FOLIO-OLDER-BODY')], termIds: ids },
  }), 'older post');
  await ok(await api.post('/api/v1/content/post', {
    data: { title: 'Folio new project', slug: 'folio-new-project', excerpt: 'The newest project.', status: 'published', contentBlocks: [text('FOLIO-NEW-BODY'), { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'The brief' }] }], termIds: ids },
  }), 'new post');
  await ok(await api.post('/api/v1/content/page', { data: { title: 'Folio test page', slug: 'folio-test-page', status: 'published', contentBlocks: [text('FOLIO-PAGE-BODY')] } }), 'page');

  cpSync(resolve(import.meta.dirname, '..', '..', '..', '..', 'free-themes', 'folio'), join(dirname(process.env.MAYO_E2E_STATE!), 'themes', 'folio'), { recursive: true });
  const list = (await ok(await api.get('/api/v1/themes'), 'list themes')) as { data: Array<{ slug: string; type?: string }> | { items: Array<{ slug: string; type?: string }> } };
  const items = Array.isArray(list.data) ? list.data : list.data.items;
  expect(items.find((t) => t.slug === 'folio')?.type).toBe('astro');
  await ok(await api.post('/api/v1/themes/folio/activate', { data: {} }), 'activate folio');
});

test.afterAll(async () => {
  await api?.post('/api/v1/themes/default/activate', { data: {} });
  await api?.dispose();
});

test.use({ storageState: { cookies: [], origins: [] } });

for (const [name, path, status, body] of [
  ['home', '/', 200, 'Folio new project'],
  ['project', '/post/folio-older-project', 200, 'FOLIO-OLDER-BODY'],
  ['page', '/folio-test-page', 200, 'FOLIO-PAGE-BODY'],
  ['category', '/category/folio-branding', 200, 'Folio older project'],
  ['search', '/search?q=Folio', 200, 'Folio new project'],
  ['404', '/no-such-page-folio', 404, 'This page is not here'],
] as const) {
  test(`Folio ${name} renders`, async ({ page }, testInfo) => {
    const res = await page.goto(path);
    expect(res?.status()).toBe(status);
    await expect(page.locator('main#main')).toContainText(body);
    await expect(page.locator('h1')).toHaveCount(1);
    await expect(page.locator('link[href="/folio/folio.css"]')).toHaveCount(1);
    expect(await page.locator('script:not([src]):not([type="application/ld+json"])').count(), 'inline scripts').toBe(0);
    await expectAccessible(page, testInfo);
  });
}

test('Folio shows work tiles with type filters and more work under a project', async ({ page }) => {
  await page.goto('/');
  const tile = page.locator('.work .tile', { has: page.locator('.tile-title', { hasText: 'Folio new project' }) });
  await expect(tile.locator('.tile-meta')).toContainText('Folio branding');
  await expect(page.locator('.filters a[aria-current="page"]')).toHaveText('All');
  // A project without a picture gets a lettered tile instead of a hole.
  await expect(tile.locator('.tile-mark')).toHaveText('FN');
  await page.goto('/category/folio-branding');
  await expect(page.locator('.filters a[aria-current="page"]')).toHaveText('Folio branding');
  await page.goto('/post/folio-older-project');
  await expect(page.locator('.facts')).toContainText('Folio branding');
  await expect(page.locator('aside.more h2')).toHaveText('More work');
  await expect(page.locator('aside.more .tile-title')).toContainText(['Folio new project']);
  await expect(page.locator('aside.more')).not.toContainText('Folio older project');
});

test('Folio dark mode keeps readable colours', async ({ browser }, testInfo) => {
  const context = await browser.newContext({ colorScheme: 'dark' });
  const page = await context.newPage();
  await page.goto(`${process.env.MAYO_E2E_URL}/post/folio-new-project`);
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgb(16, 17, 18)');
  await expectAccessible(page, testInfo);
  await context.close();
});
