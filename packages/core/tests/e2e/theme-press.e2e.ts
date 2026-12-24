import { cpSync, existsSync, mkdirSync, symlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test, expect, request, type APIRequestContext } from '@playwright/test';
import { expectAccessible } from './helpers';

// The free Press magazine theme (free-themes/press) installs into the site's themes folder like an
// upload, builds on activation, and renders home (newest post as the lead story), a post (with "More in
// <section>"), a page, a category archive, search and 404 with one h1, its own stylesheet, no inline
// scripts and no serious axe violations (light and dark).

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
  const section = (await ok(await api.post('/api/v1/taxonomies/category/terms', { data: { name: 'Press section', slug: 'press-section' } }), 'category')) as { data: { term: { id: string } } };
  const ids = [section.data.term.id];
  await ok(await api.post('/api/v1/content/post', {
    data: { title: 'Press older story', slug: 'press-older-story', excerpt: 'The first story.', status: 'published', publishedAt: new Date(Date.now() - 60_000).toISOString(), contentBlocks: [text('PRESS-OLDER-BODY')], termIds: ids },
  }), 'older post');
  await ok(await api.post('/api/v1/content/post', {
    data: { title: 'Press lead story', slug: 'press-lead-story', excerpt: 'The newest story.', status: 'published', contentBlocks: [text('PRESS-LEAD-BODY'), { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'A section' }] }], termIds: ids },
  }), 'lead post');
  await ok(await api.post('/api/v1/content/page', { data: { title: 'Press test page', slug: 'press-test-page', status: 'published', contentBlocks: [text('PRESS-PAGE-BODY')] } }), 'page');

  cpSync(resolve(import.meta.dirname, '..', '..', '..', '..', 'free-themes', 'press'), join(dirname(process.env.MAYO_E2E_STATE!), 'themes', 'press'), { recursive: true });
  const list = (await ok(await api.get('/api/v1/themes'), 'list themes')) as { data: Array<{ slug: string; type?: string }> | { items: Array<{ slug: string; type?: string }> } };
  const items = Array.isArray(list.data) ? list.data : list.data.items;
  expect(items.find((t) => t.slug === 'press')?.type).toBe('astro');
  await ok(await api.post('/api/v1/themes/press/activate', { data: {} }), 'activate press');
});

test.afterAll(async () => {
  await api?.post('/api/v1/themes/default/activate', { data: {} });
  await api?.dispose();
});

test.use({ storageState: { cookies: [], origins: [] } });

for (const [name, path, status, body] of [
  ['home', '/', 200, 'Press lead story'],
  ['post', '/post/press-older-story', 200, 'PRESS-OLDER-BODY'],
  ['page', '/press-test-page', 200, 'PRESS-PAGE-BODY'],
  ['category', '/category/press-section', 200, 'Press older story'],
  ['search', '/search?q=Press', 200, 'Press lead story'],
  ['404', '/no-such-page-press', 404, 'This page is not here'],
] as const) {
  test(`Press ${name} renders`, async ({ page }, testInfo) => {
    const res = await page.goto(path);
    expect(res?.status()).toBe(status);
    await expect(page.locator('main#main')).toContainText(body);
    await expect(page.locator('h1')).toHaveCount(1);
    await expect(page.locator('link[href="/press/press.css"]')).toHaveCount(1);
    expect(await page.locator('script:not([src]):not([type="application/ld+json"])').count(), 'inline scripts').toBe(0);
    await expectAccessible(page, testInfo);
  });
}

test('Press shows the newest post as the lead and more stories from its section', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.front-lead .story-title')).toHaveText('Press lead story');
  await expect(page.locator('.front-lead .kicker')).toHaveText('Press section');
  await page.goto('/post/press-older-story');
  await expect(page.locator('aside.more h2')).toHaveText('More in Press section');
  await expect(page.locator('aside.more .story-title')).toContainText(['Press lead story']);
  await expect(page.locator('aside.more')).not.toContainText('Press older story');
});

test('Press dark mode keeps readable colours', async ({ browser }, testInfo) => {
  const context = await browser.newContext({ colorScheme: 'dark' });
  const page = await context.newPage();
  await page.goto(`${process.env.MAYO_E2E_URL}/post/press-lead-story`);
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgb(18, 19, 22)');
  await expectAccessible(page, testInfo);
  await context.close();
});
