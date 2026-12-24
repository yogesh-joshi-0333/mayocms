import { cpSync, existsSync, mkdirSync, symlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test, expect, request, type APIRequestContext } from '@playwright/test';
import { expectAccessible } from './helpers';

// The free Margin blog theme (free-themes/margin) installs into the site's themes folder like an
// upload, builds on activation, and renders home, a post (with tag), a page, a tag archive, search and
// 404 with one h1, its own stylesheet, no inline scripts and no serious axe violations (light and dark).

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
  const tag = (await ok(await api.post('/api/v1/taxonomies/post_tag/terms', { data: { name: 'Margin tag', slug: 'margin-tag' } }), 'tag')) as { data: { term: { id: string } } };
  await ok(await api.post('/api/v1/content/post', {
    data: { title: 'Margin test post', slug: 'margin-test-post', excerpt: 'A post for Margin.', status: 'published', contentBlocks: [text('MARGIN-POST-BODY'), { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'A section' }] }], termIds: [tag.data.term.id] },
  }), 'post');
  await ok(await api.post('/api/v1/content/page', { data: { title: 'Margin test page', slug: 'margin-test-page', status: 'published', contentBlocks: [text('MARGIN-PAGE-BODY')] } }), 'page');

  cpSync(resolve(import.meta.dirname, '..', '..', '..', '..', 'free-themes', 'margin'), join(dirname(process.env.MAYO_E2E_STATE!), 'themes', 'margin'), { recursive: true });
  const list = (await ok(await api.get('/api/v1/themes'), 'list themes')) as { data: Array<{ slug: string; type?: string }> | { items: Array<{ slug: string; type?: string }> } };
  const items = Array.isArray(list.data) ? list.data : list.data.items;
  expect(items.find((t) => t.slug === 'margin')?.type).toBe('astro');
  await ok(await api.post('/api/v1/themes/margin/activate', { data: {} }), 'activate margin');
});

test.afterAll(async () => {
  await api?.post('/api/v1/themes/default/activate', { data: {} });
  await api?.dispose();
});

test.use({ storageState: { cookies: [], origins: [] } });

for (const [name, path, status, body] of [
  ['home', '/', 200, 'Margin test post'],
  ['post', '/post/margin-test-post', 200, 'MARGIN-POST-BODY'],
  ['page', '/margin-test-page', 200, 'MARGIN-PAGE-BODY'],
  ['tag', '/tag/margin-tag', 200, 'Margin test post'],
  ['search', '/search?q=Margin', 200, 'Margin test post'],
  ['404', '/no-such-page-margin', 404, 'This page is not here'],
] as const) {
  test(`Margin ${name} renders`, async ({ page }, testInfo) => {
    const res = await page.goto(path);
    expect(res?.status()).toBe(status);
    await expect(page.locator('main#main')).toContainText(body);
    await expect(page.locator('h1')).toHaveCount(1);
    await expect(page.locator('link[href="/margin/margin.css"]')).toHaveCount(1);
    expect(await page.locator('script:not([src]):not([type="application/ld+json"])').count(), 'inline scripts').toBe(0);
    await expectAccessible(page, testInfo);
  });
}

test('Margin dark mode keeps readable colours', async ({ browser }, testInfo) => {
  const context = await browser.newContext({ colorScheme: 'dark' });
  const page = await context.newPage();
  await page.goto(`${process.env.MAYO_E2E_URL}/post/margin-test-post`);
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgb(22, 23, 26)');
  await expectAccessible(page, testInfo);
  await context.close();
});
