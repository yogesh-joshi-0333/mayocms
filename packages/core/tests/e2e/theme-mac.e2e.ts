import { cpSync, existsSync, mkdirSync, symlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test, expect, request, type APIRequestContext } from '@playwright/test';
import { expectAccessible } from './helpers';

// The free MAC theme (free-themes/mac in the repo, offered as a source ZIP in the marketplace) installs
// into the site's themes folder like an upload, builds on activation, and renders home, a post, a page and 404.

let api: APIRequestContext;

async function ok(res: Awaited<ReturnType<APIRequestContext['post']>>, what: string) {
  if (!res.ok()) throw new Error(`${what}: ${res.status()} ${await res.text()}`);
  return res.json();
}

const text = (t: string) => ({ type: 'paragraph', content: [{ type: 'text', text: t }] });

test.describe.configure({ mode: 'default' });

let category = '';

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
  const cat = (await ok(await api.post('/api/v1/taxonomies/category/terms', { data: { name: 'MAC news', slug: 'mac-news' } }), 'category')) as { data: { term: { id: string } } };
  category = cat.data.term.id;
  await ok(await api.post('/api/v1/content/post', { data: { title: 'MAC locked post', slug: 'mac-locked-post', status: 'published', visibility: 'password', password: 'mac-open', contentBlocks: [text('MAC-LOCKED-BODY')] } }), 'locked post');
  await ok(await api.post('/api/v1/content/post', { data: { title: 'MAC test post', slug: 'mac-test-post', excerpt: 'A post.', status: 'published', contentBlocks: [text('MAC-POST-BODY')], termIds: [category] } }), 'post');
  await ok(await api.post('/api/v1/content/page', { data: { title: 'MAC test page', slug: 'mac-test-page', status: 'published', contentBlocks: [text('MAC-PAGE-BODY'), { type: 'columns', attrs: { columns: 2, items: ['One', 'Two'] } }] } }), 'page');

  // Install the theme source into the site's themes folder (what a marketplace install of the source ZIP does).
  cpSync(resolve(import.meta.dirname, '..', '..', '..', '..', 'free-themes', 'mac'), join(dirname(process.env.MAYO_E2E_STATE!), 'themes', 'mac'), { recursive: true });
  const list = (await ok(await api.get('/api/v1/themes'), 'list themes')) as { data: Array<{ slug: string; type?: string }> | { items: Array<{ slug: string; type?: string }> } };
  const items = Array.isArray(list.data) ? list.data : list.data.items;
  expect(items.find((t) => t.slug === 'mac')?.type).toBe('astro');
  await ok(await api.post('/api/v1/themes/mac/activate', { data: {} }), 'activate mac');
});

test.afterAll(async () => {
  await api?.post('/api/v1/themes/default/activate', { data: {} });
  await api?.dispose();
});

test.use({ storageState: { cookies: [], origins: [] } });

for (const [name, path, status, body] of [
  ['home', '/', 200, 'MAC test post'],
  ['post', '/post/mac-test-post', 200, 'MAC-POST-BODY'],
  ['page', '/mac-test-page', 200, 'MAC-PAGE-BODY'],
  ['category', '/category/mac-news', 200, 'MAC test post'],
  ['search', '/search?q=MAC', 200, 'for “MAC”'],
  ['404', '/no-such-page-mac', 404, 'This page went off the curve'],
] as const) {
  test(`MAC ${name} renders`, async ({ page }) => {
    const res = await page.goto(path);
    expect(res?.status()).toBe(status);
    await expect(page.locator('main#main')).toContainText(body);
    await expect(page.locator('h1')).toHaveCount(1);
    await expect(page.locator('link[href="/mac/template.css"]')).toHaveCount(1);
    expect(await page.locator('script:not([src]):not([type="application/ld+json"])').count(), 'inline scripts').toBe(0);
  });
}

test('MAC home shows no section without content, and nothing invented', async ({ page }) => {
  await page.goto('/');
  for (const id of ['testimonials', 'faq', 'work']) await expect(page.locator(`#${id}`)).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText(/Trusted by|230\+|920/);
});

test('MAC opens a password post with its password', async ({ page }) => {
  const res = await page.goto('/post/mac-locked-post');
  expect(res?.headers()['cache-control']).toContain('no-store');
  await expect(page.locator('main')).not.toContainText('MAC-LOCKED-BODY');
  await page.getByRole('textbox', { name: 'Password' }).fill('mac-open');
  await page.getByRole('button', { name: 'Unlock' }).click();
  await expect(page.locator('main')).toContainText('MAC-LOCKED-BODY');
});

for (const path of ['/', '/post/mac-locked-post', '/category/mac-news', '/search?q=MAC']) {
  test(`MAC ${path} has no serious accessibility problem and no sideways scroll on a phone`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 360, height: 780 });
    await page.goto(path);
    await expectAccessible(page, testInfo);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  });
}
