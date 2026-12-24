import { cpSync, existsSync, mkdirSync, symlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test, expect, request, type APIRequestContext } from '@playwright/test';
import { expectAccessible } from './helpers';

// The free Keystone local service theme (free-themes/keystone) installs into the site's themes folder like
// an upload, builds on activation, and renders home (introduction with "Get a quote" and the tap-to-call
// number from the `contact` page, "Our services" cards from the `services` page, "Areas we cover" from the
// `areas` page, post cards), a post, a page, a category archive, search and 404 with one h1, its own
// stylesheet, no inline scripts and no serious axe violations (light and dark). The "Need a hand?" band
// shows on every page except the `quote` page.

let api: APIRequestContext;

async function ok(res: Awaited<ReturnType<APIRequestContext['post']>>, what: string) {
  if (!res.ok()) throw new Error(`${what}: ${res.status()} ${await res.text()}`);
  return res.json();
}

const text = (t: string) => ({ type: 'paragraph', content: [{ type: 'text', text: t }] });

const heading = (t: string) => ({ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: t }] });

const list = (...items: string[]) => ({ type: 'bulletList', content: items.map((i) => ({ type: 'listItem', content: [text(i)] })) });

let quoteId = '';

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
  const cat = (await ok(await api.post('/api/v1/taxonomies/category/terms', { data: { name: 'Keystone tips', slug: 'keystone-tips' } }), 'category')) as { data: { term: { id: string } } };
  const ids = [cat.data.term.id];
  await ok(await api.post('/api/v1/content/post', {
    data: { title: 'Keystone older tip', slug: 'keystone-older-tip', excerpt: 'Bleed your radiators.', status: 'published', publishedAt: new Date(Date.now() - 60_000).toISOString(), contentBlocks: [text('KEYSTONE-OLDER-BODY')], termIds: ids },
  }), 'older post');
  await ok(await api.post('/api/v1/content/post', {
    data: { title: 'Keystone new job', slug: 'keystone-new-job', excerpt: 'A full bathroom in five days.', status: 'published', contentBlocks: [text('KEYSTONE-NEW-BODY')], termIds: ids },
  }), 'new post');
  await ok(await api.post('/api/v1/content/page', { data: { title: 'Keystone test page', slug: 'keystone-test-page', status: 'published', contentBlocks: [text('KEYSTONE-PAGE-BODY')] } }), 'page');

  // The contact page (a fresh install already has one) carries the phone number; services, areas and quote pages.
  const pages = (await ok(await api.get('/api/v1/content/page?limit=100'), 'list pages')) as { data: { items: Array<{ id: string; slug: string }> } };
  const upsert = async (slug: string, data: Record<string, unknown>) => {
    const existing = pages.data.items.find((p) => p.slug === slug);
    const res = (await ok(existing ? await api.patch(`/api/v1/content/page/${existing.id}`, { data }) : await api.post('/api/v1/content/page', { data: { ...data, slug } }), `${slug} page`)) as { data?: { post?: { id?: string } } };
    // Only a page this suite created is removed again afterwards.
    return existing ? '' : (res.data?.post?.id ?? '');
  };
  await upsert('contact', { title: 'Contact', status: 'published', contentBlocks: [text('Call us on 020 7946 0958, Monday to Saturday.')] });
  await upsert('services', {
    title: 'Services',
    status: 'published',
    contentBlocks: [text('Everything for your home.'), heading('Boiler repair'), text('Same-day visits for most breakdowns.'), heading('Bathrooms'), text('Fitted in a week.')],
  });
  await upsert('areas', { title: 'Areas', status: 'published', contentBlocks: [text('We cover:'), list('Camden', 'Islington', 'Hackney')] });
  quoteId = await upsert('quote', { title: 'Get a quote', excerpt: 'KEYSTONE-QUOTE-LINE', status: 'published', contentBlocks: [text('Tell us what needs doing.')] });

  cpSync(resolve(import.meta.dirname, '..', '..', '..', '..', 'free-themes', 'keystone'), join(dirname(process.env.MAYO_E2E_STATE!), 'themes', 'keystone'), { recursive: true });
  const themes = (await ok(await api.get('/api/v1/themes'), 'list themes')) as { data: Array<{ slug: string; type?: string }> | { items: Array<{ slug: string; type?: string }> } };
  const items = Array.isArray(themes.data) ? themes.data : themes.data.items;
  expect(items.find((t) => t.slug === 'keystone')?.type).toBe('astro');
  await ok(await api.post('/api/v1/themes/keystone/activate', { data: {} }), 'activate keystone');
});

test.afterAll(async () => {
  // The quote page is Keystone's own; take it away so later suites see the usual pages.
  if (quoteId) await api?.delete(`/api/v1/content/page/${quoteId}`);
  await api?.post('/api/v1/themes/default/activate', { data: {} });
  await api?.dispose();
});

test.use({ storageState: { cookies: [], origins: [] } });

for (const [name, path, status, body] of [
  ['home', '/', 200, 'Keystone new job'],
  ['post', '/post/keystone-older-tip', 200, 'KEYSTONE-OLDER-BODY'],
  ['page', '/keystone-test-page', 200, 'KEYSTONE-PAGE-BODY'],
  ['category', '/category/keystone-tips', 200, 'Keystone older tip'],
  ['search', '/search?q=Keystone', 200, 'Keystone new job'],
  ['404', '/no-such-page-keystone', 404, 'This page is not here'],
] as const) {
  test(`Keystone ${name} renders`, async ({ page }, testInfo) => {
    const res = await page.goto(path);
    expect(res?.status()).toBe(status);
    await expect(page.locator('main#main')).toContainText(body);
    await expect(page.locator('h1')).toHaveCount(1);
    await expect(page.locator('link[href="/keystone/keystone.css"]')).toHaveCount(1);
    expect(await page.locator('script:not([src]):not([type="application/ld+json"])').count(), 'inline scripts').toBe(0);
    await expectAccessible(page, testInfo);
  });
}

test('Keystone front page shows the quote and call buttons, services, areas and post cards', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.hero a', { hasText: 'Get a quote' })).toHaveAttribute('href', '/quote');
  await expect(page.locator('.hero a', { hasText: 'Call 020 7946 0958' })).toHaveAttribute('href', 'tel:02079460958');
  await expect(page.locator('.site-header a.nav-cta')).toHaveAttribute('href', '/quote');
  await expect(page.locator('.site-header a.nav-phone')).toHaveAttribute('href', 'tel:02079460958');
  await expect(page.locator('.services h2')).toHaveText('Our services');
  await expect(page.locator('.services .service-title')).toHaveText(['Boiler repair', 'Bathrooms']);
  await expect(page.locator('.services .service-text').first()).toHaveText('Same-day visits for most breakdowns.');
  await expect(page.locator('.areas .area-list li')).toHaveText(['Camden', 'Islington', 'Hackney']);
  const card = page.locator('.news .tile', { has: page.locator('.tile-title', { hasText: 'Keystone new job' }) });
  await expect(card.locator('.tile-excerpt')).toHaveText('A full bathroom in five days.');
  await expect(card.locator('.tile-mark')).toHaveText('KN');
  // No mayo-faq plugin on this site: reviews and questions are left out.
  await expect(page.locator('.quotes')).toHaveCount(0);
  await expect(page.locator('.questions')).toHaveCount(0);
  await expect(page.locator('.call-band')).toContainText('KEYSTONE-QUOTE-LINE');
});

test('Keystone shows the call band everywhere except on the quote page', async ({ page }) => {
  await page.goto('/post/keystone-older-tip');
  await expect(page.locator('.call-band a', { hasText: 'Get a quote' })).toHaveAttribute('href', '/quote');
  await expect(page.locator('.call-band a', { hasText: 'Call' })).toHaveAttribute('href', 'tel:02079460958');
  await expect(page.locator('aside.more h2')).toHaveText('More tips and news');
  await expect(page.locator('aside.more .tile-title')).toContainText(['Keystone new job']);
  await page.goto('/quote');
  await expect(page.locator('.call-band')).toHaveCount(0);
  await expect(page.locator('.site-header a.nav-cta')).toHaveAttribute('aria-current', 'page');
});

test('Keystone dark mode keeps readable colours', async ({ browser }, testInfo) => {
  const context = await browser.newContext({ colorScheme: 'dark' });
  const page = await context.newPage();
  await page.goto(`${process.env.MAYO_E2E_URL}/`);
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgb(14, 20, 17)');
  await expectAccessible(page, testInfo);
  await context.close();
});
