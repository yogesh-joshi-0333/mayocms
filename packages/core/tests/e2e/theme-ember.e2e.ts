import { cpSync, existsSync, mkdirSync, symlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test, expect, request, type APIRequestContext } from '@playwright/test';
import { expectAccessible } from './helpers';

// The free Ember restaurant theme (free-themes/ember) installs into the site's themes folder like an
// upload, builds on activation, and renders home (introduction with "Book a table" and "See the menu",
// "From the menu" dishes, "Visit us" from the `visit` page, news cards), a post, a page, the parsed menu
// page, a category archive, search and 404 with one h1, its own stylesheet, no inline scripts and no
// serious axe violations (light and dark). The booking band shows on every page except `reservations`.

let api: APIRequestContext;

async function ok(res: Awaited<ReturnType<APIRequestContext['post']>>, what: string) {
  if (!res.ok()) throw new Error(`${what}: ${res.status()} ${await res.text()}`);
  return res.json();
}

const text = (t: string) => ({ type: 'paragraph', content: [{ type: 'text', text: t }] });

const heading = (t: string) => ({ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: t }] });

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
  const cat = (await ok(await api.post('/api/v1/taxonomies/category/terms', { data: { name: 'Ember news', slug: 'ember-news' } }), 'category')) as { data: { term: { id: string } } };
  const ids = [cat.data.term.id];
  await ok(await api.post('/api/v1/content/post', {
    data: { title: 'Ember older note', slug: 'ember-older-note', excerpt: 'Summer hours start.', status: 'published', publishedAt: new Date(Date.now() - 60_000).toISOString(), contentBlocks: [text('EMBER-OLDER-BODY')], termIds: ids },
  }), 'older post');
  await ok(await api.post('/api/v1/content/post', {
    data: { title: 'Ember new dish', slug: 'ember-new-dish', excerpt: 'Wild garlic soup is back.', status: 'published', contentBlocks: [text('EMBER-NEW-BODY')], termIds: ids },
  }), 'new post');
  await ok(await api.post('/api/v1/content/page', { data: { title: 'Ember test page', slug: 'ember-test-page', status: 'published', contentBlocks: [text('EMBER-PAGE-BODY')] } }), 'page');

  const pages = (await ok(await api.get('/api/v1/content/page?limit=100'), 'list pages')) as { data: { items: Array<{ id: string; slug: string }> } };
  const upsert = async (slug: string, data: Record<string, unknown>) => {
    const existing = pages.data.items.find((p) => p.slug === slug);
    await ok(existing ? await api.patch(`/api/v1/content/page/${existing.id}`, { data }) : await api.post('/api/v1/content/page', { data: { ...data, slug } }), `${slug} page`);
  };
  await upsert('menu', {
    title: 'Menu',
    status: 'published',
    contentBlocks: [heading('Starters'), text('Served until 3 pm.'), text('Lentil soup — 6.50'), text('Red lentils, cumin, lemon.'), text('Flatbread ... 4'), heading('Drinks'), text('Mint tea — 3')],
  });
  await upsert('visit', { title: 'Visit', status: 'published', contentBlocks: [text('EMBER-HOURS Tue to Sun, 12 to 22.')] });
  await upsert('reservations', { title: 'Reservations', excerpt: 'EMBER-BOOK-LINE', status: 'published', contentBlocks: [text('Call us to book.')] });

  cpSync(resolve(import.meta.dirname, '..', '..', '..', '..', 'free-themes', 'ember'), join(dirname(process.env.MAYO_E2E_STATE!), 'themes', 'ember'), { recursive: true });
  const list = (await ok(await api.get('/api/v1/themes'), 'list themes')) as { data: Array<{ slug: string; type?: string }> | { items: Array<{ slug: string; type?: string }> } };
  const items = Array.isArray(list.data) ? list.data : list.data.items;
  expect(items.find((t) => t.slug === 'ember')?.type).toBe('astro');
  await ok(await api.post('/api/v1/themes/ember/activate', { data: {} }), 'activate ember');
});

test.afterAll(async () => {
  await api?.post('/api/v1/themes/default/activate', { data: {} });
  await api?.dispose();
});

test.use({ storageState: { cookies: [], origins: [] } });

for (const [name, path, status, body] of [
  ['home', '/', 200, 'Ember new dish'],
  ['post', '/post/ember-older-note', 200, 'EMBER-OLDER-BODY'],
  ['page', '/ember-test-page', 200, 'EMBER-PAGE-BODY'],
  ['menu', '/menu', 200, 'Lentil soup'],
  ['category', '/category/ember-news', 200, 'Ember older note'],
  ['search', '/search?q=Ember', 200, 'Ember new dish'],
  ['404', '/no-such-page-ember', 404, 'This page is not here'],
] as const) {
  test(`Ember ${name} renders`, async ({ page }, testInfo) => {
    const res = await page.goto(path);
    expect(res?.status()).toBe(status);
    await expect(page.locator('main#main')).toContainText(body);
    await expect(page.locator('h1')).toHaveCount(1);
    await expect(page.locator('link[href="/ember/ember.css"]')).toHaveCount(1);
    expect(await page.locator('script:not([src]):not([type="application/ld+json"])').count(), 'inline scripts').toBe(0);
    await expectAccessible(page, testInfo);
  });
}

test('Ember front page shows booking, the first dishes, the visit text and news cards', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.hero a', { hasText: 'Book a table' })).toHaveAttribute('href', '/reservations');
  await expect(page.locator('.hero a', { hasText: 'See the menu' })).toHaveAttribute('href', '/menu');
  await expect(page.locator('.site-header a.nav-cta')).toHaveAttribute('href', '/reservations');
  await expect(page.locator('.highlights h2')).toHaveText('From the menu');
  await expect(page.locator('.highlights .dish-name')).toHaveText(['Lentil soup', 'Flatbread', 'Mint tea']);
  await expect(page.locator('.highlights .dish-price').first()).toHaveText('6.50');
  await expect(page.locator('.visit')).toContainText('EMBER-HOURS');
  const card = page.locator('.news .tile', { has: page.locator('.tile-title', { hasText: 'Ember new dish' }) });
  await expect(card.locator('.tile-excerpt')).toHaveText('Wild garlic soup is back.');
  await expect(card.locator('.tile-mark')).toHaveText('EN');
  // No mayo-events or mayo-faq plugin on this site: those sections are left out.
  await expect(page.locator('.events')).toHaveCount(0);
  await expect(page.locator('.quotes')).toHaveCount(0);
  await expect(page.locator('.book-band')).toContainText('EMBER-BOOK-LINE');
});

test('Ember menu page shows sections, notes, prices and descriptions', async ({ page }) => {
  await page.goto('/menu');
  await expect(page.locator('.menu-title')).toHaveText(['Starters', 'Drinks']);
  await expect(page.locator('.menu-note')).toHaveText('Served until 3 pm.');
  const soup = page.locator('.dish', { has: page.locator('.dish-name', { hasText: 'Lentil soup' }) });
  await expect(soup.locator('.dish-price')).toHaveText('6.50');
  await expect(soup.locator('.dish-desc')).toHaveText('Red lentils, cumin, lemon.');
  await expect(page.locator('.dish-name')).toHaveCount(3);
});

test('Ember shows the booking band everywhere except on the reservations page', async ({ page }) => {
  await page.goto('/post/ember-older-note');
  await expect(page.locator('.book-band a')).toHaveAttribute('href', '/reservations');
  await expect(page.locator('aside.more h2')).toHaveText('More news');
  await expect(page.locator('aside.more .tile-title')).toContainText(['Ember new dish']);
  await page.goto('/reservations');
  await expect(page.locator('.book-band')).toHaveCount(0);
  await expect(page.locator('.site-header a.nav-cta')).toHaveAttribute('aria-current', 'page');
});

test('Ember dark mode keeps readable colours', async ({ browser }, testInfo) => {
  const context = await browser.newContext({ colorScheme: 'dark' });
  const page = await context.newPage();
  await page.goto(`${process.env.MAYO_E2E_URL}/`);
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgb(21, 17, 14)');
  await expectAccessible(page, testInfo);
  await context.close();
});
