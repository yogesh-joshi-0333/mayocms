import { cpSync, existsSync, mkdirSync, symlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test, expect, request, type APIRequestContext } from '@playwright/test';
import { expectAccessible } from './helpers';

// The free Hearth real estate theme (free-themes/hearth) installs into the site's themes folder like an
// upload, builds on activation, and renders home ("See properties" to the listing category, "Book a
// valuation", listing cards with prices, status and key facts, areas, blog posts without the listings),
// the listing category, a listing (price, reduced price, status, facts, viewing button from its button
// block; the viewing page fallback; a sold listing without a button), the valuation band, a blog post, a
// page, search and 404 with one h1, its own stylesheet, no inline scripts and no serious axe violations
// (light and dark).

let api: APIRequestContext;

async function ok(res: Awaited<ReturnType<APIRequestContext['post']>>, what: string) {
  if (!res.ok()) throw new Error(`${what}: ${res.status()} ${await res.text()}`);
  return res.json();
}

const text = (...lines: string[]) => ({ type: 'paragraph', content: lines.flatMap((l, i) => (i > 0 ? [{ type: 'hardBreak' }, { type: 'text', text: l }] : [{ type: 'text', text: l }])) });
const list = (...items: string[]) => ({ type: 'bulletList', content: items.map((i) => ({ type: 'listItem', content: [text(i)] })) });
const button = (url: string, label: string) => ({ type: 'button', attrs: { url, label, style: 'primary' } });

const createdPages: string[] = [];
const createdTerms: string[] = [];

test.describe.configure({ mode: 'serial' });

async function term(taxonomy: 'category' | 'post_tag', name: string, slug: string): Promise<string> {
  const all = (await ok(await api.get(`/api/v1/taxonomies/${taxonomy}/terms`), `${taxonomy} terms`)) as { data: { items: Array<{ id: string; slug: string }> } };
  const found = all.data.items.find((t) => t.slug === slug);
  if (found) return found.id;
  const res = (await ok(await api.post(`/api/v1/taxonomies/${taxonomy}/terms`, { data: { name, slug } }), `${slug} term`)) as { data: { term: { id: string } } };
  createdTerms.push(res.data.term.id);
  return res.data.term.id;
}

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
  const listings = await term('category', 'Listings', 'listings');
  const blog = await term('category', 'Hearth blog', 'hearth-blog');
  const sold = await term('post_tag', 'Sold', 'sold');
  const older = new Date(Date.now() - 180_000).toISOString();
  const old = new Date(Date.now() - 120_000).toISOString();
  await ok(await api.post('/api/v1/content/post', {
    data: { title: 'Hearth mill lane house', slug: 'hearth-mill-lane-house', excerpt: 'A bright family home.', status: 'published', publishedAt: older, termIds: [listings],
      contentBlocks: [
        text('Price: $420,000 (was $450,000)', 'Status: For sale', 'Type: House', 'Beds: 3', 'Baths: 2', 'Area: 1,450 sq ft', 'Location: Riverside'),
        button('/book/hearth-mill', 'Book a tour'),
        text('HEARTH-MILL-BODY'),
      ] },
  }), 'mill lane listing');
  await ok(await api.post('/api/v1/content/post', {
    data: { title: 'Hearth river flat', slug: 'hearth-river-flat', excerpt: 'Two rooms by the water.', status: 'published', publishedAt: old, termIds: [listings],
      contentBlocks: [text('Rent: $1,800 / month'), text('Beds: 1'), text('Location: Old Town'), text('HEARTH-FLAT-BODY')] },
  }), 'river flat listing');
  await ok(await api.post('/api/v1/content/post', {
    data: { title: 'Hearth hill cottage', slug: 'hearth-hill-cottage', excerpt: 'Sold in a week.', status: 'published', termIds: [listings, sold],
      contentBlocks: [text('Price: $310,000', 'Beds: 2'), text('HEARTH-COTTAGE-BODY')] },
  }), 'sold listing');
  await ok(await api.post('/api/v1/content/post', {
    data: { title: 'Hearth market news', slug: 'hearth-market-news', excerpt: 'Prices this spring.', status: 'published', termIds: [blog], contentBlocks: [text('HEARTH-NEWS-BODY')] },
  }), 'blog post');
  await ok(await api.post('/api/v1/content/page', { data: { title: 'Hearth test page', slug: 'hearth-test-page', status: 'published', contentBlocks: [text('HEARTH-PAGE-BODY')] } }), 'page');

  // The viewing, valuation and areas pages; a page that already exists is updated and left in place.
  const pages = (await ok(await api.get('/api/v1/content/page?limit=100'), 'list pages')) as { data: { items: Array<{ id: string; slug: string }> } };
  const upsert = async (slug: string, data: Record<string, unknown>) => {
    const existing = pages.data.items.find((p) => p.slug === slug);
    const res = (await ok(existing ? await api.patch(`/api/v1/content/page/${existing.id}`, { data }) : await api.post('/api/v1/content/page', { data: { ...data, slug } }), `${slug} page`)) as { data?: { post?: { id?: string } } };
    if (!existing && res.data?.post?.id) createdPages.push(res.data.post.id);
  };
  await upsert('viewing', { title: 'Book a viewing', status: 'published', contentBlocks: [text('Tell us when suits you.')] });
  await upsert('valuation', { title: 'Free valuation', excerpt: 'HEARTH-VALUATION-LINE', status: 'published', contentBlocks: [text('HEARTH-VALUATION-BODY')] });
  await upsert('areas', { title: 'Areas we cover', status: 'published', contentBlocks: [text('We sell homes in:'), list('Riverside', 'Old Town', 'Hillside')] });

  cpSync(resolve(import.meta.dirname, '..', '..', '..', '..', 'free-themes', 'hearth'), join(dirname(process.env.MAYO_E2E_STATE!), 'themes', 'hearth'), { recursive: true });
  const themes = (await ok(await api.get('/api/v1/themes'), 'list themes')) as { data: Array<{ slug: string; type?: string }> | { items: Array<{ slug: string; type?: string }> } };
  const items = Array.isArray(themes.data) ? themes.data : themes.data.items;
  expect(items.find((t) => t.slug === 'hearth')?.type).toBe('astro');
  await ok(await api.post('/api/v1/themes/hearth/activate', { data: {} }), 'activate hearth');
});

test.afterAll(async () => {
  // The pages and terms are Hearth's own; take them away so later suites see the usual site.
  for (const id of createdPages) await api?.delete(`/api/v1/content/page/${id}`);
  for (const id of createdTerms) await api?.delete(`/api/v1/taxonomies/terms/${id}`);
  await api?.post('/api/v1/themes/default/activate', { data: {} });
  await api?.dispose();
});

test.use({ storageState: { cookies: [], origins: [] } });

for (const [name, path, status, body] of [
  ['home', '/', 200, 'Hearth river flat'],
  ['listings', '/category/listings', 200, 'Hearth mill lane house'],
  ['listing', '/post/hearth-mill-lane-house', 200, 'HEARTH-MILL-BODY'],
  ['post', '/post/hearth-market-news', 200, 'HEARTH-NEWS-BODY'],
  ['page', '/hearth-test-page', 200, 'HEARTH-PAGE-BODY'],
  ['search', '/search?q=Hearth', 200, 'Hearth market news'],
  ['404', '/no-such-page-hearth', 404, 'This page is not here'],
] as const) {
  test(`Hearth ${name} renders`, async ({ page }, testInfo) => {
    const res = await page.goto(path);
    expect(res?.status()).toBe(status);
    await expect(page.locator('main#main')).toContainText(body);
    await expect(page.locator('h1')).toHaveCount(1);
    await expect(page.locator('link[href="/hearth/hearth.css"]')).toHaveCount(1);
    expect(await page.locator('script:not([src]):not([type="application/ld+json"])').count(), 'inline scripts').toBe(0);
    await expectAccessible(page, testInfo);
  });
}

test('Hearth front page shows the buttons, listing cards, areas and blog posts', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.hero a', { hasText: 'See properties' })).toHaveAttribute('href', '/category/listings');
  await expect(page.locator('.hero a', { hasText: 'Book a valuation' })).toHaveAttribute('href', '/valuation');
  await expect(page.locator('.hero form[role="search"]')).toHaveAttribute('action', '/search');
  const list = page.locator('#listings');
  await expect(list.locator('.tile-title').first()).toContainText('Hearth hill cottage');
  const mill = list.locator('.tile', { has: page.locator('.tile-title', { hasText: 'Hearth mill lane house' }) });
  await expect(mill.locator('.listing-price')).toContainText('$420,000');
  await expect(mill.locator('.listing-price s')).toContainText('$450,000');
  await expect(mill.locator('.listing-location')).toHaveText('Riverside');
  await expect(mill.locator('.tile-meta span')).toHaveText(['3 beds', '2 baths', '1,450 sq ft']);
  await expect(mill.locator('.tile-media .status')).toHaveText('For sale');
  const cottage = list.locator('.tile', { has: page.locator('.tile-title', { hasText: 'Hearth hill cottage' }) });
  await expect(cottage).toHaveClass(/tile-gone/);
  await expect(cottage.locator('.tile-media .status')).toHaveText('Sold');
  await expect(page.locator('#areas .areas-list li')).toHaveText(['Riverside', 'Old Town', 'Hillside']);
  // Listings stay out of the blog.
  await expect(page.locator('#blog .tile-title', { hasText: 'Hearth market news' })).toHaveCount(1);
  await expect(page.locator('#blog .tile-title', { hasText: 'Hearth river flat' })).toHaveCount(0);
  // No mayo-faq plugin on this site: quotes and questions are left out.
  await expect(page.locator('.quotes')).toHaveCount(0);
  await expect(page.locator('.questions')).toHaveCount(0);
  // The valuation band, with the valuation page excerpt.
  await expect(page.locator('.valuation-band')).toContainText('HEARTH-VALUATION-LINE');
});

test('Hearth listing page shows the price, status, facts and its own button once', async ({ page }) => {
  await page.goto('/post/hearth-mill-lane-house');
  const box = page.locator('.listing-box');
  await expect(box.locator('.listing-price strong')).toHaveText('$420,000');
  await expect(box.locator('.listing-price s')).toContainText('$450,000');
  await expect(box.locator('.status')).toHaveText('For sale');
  await expect(box.locator('.listing-facts dt')).toHaveText(['Type', 'Beds', 'Baths', 'Area', 'Location']);
  const viewing = box.locator('a.btn');
  await expect(viewing).toHaveAttribute('href', '/book/hearth-mill');
  await expect(viewing).toContainText('Book a tour');
  await expect(page.locator('.listing-head .listing-location')).toHaveText('Riverside');
  // The fact lines and the button are not repeated in the text.
  await expect(page.locator('.prose')).toContainText('HEARTH-MILL-BODY');
  await expect(page.locator('.prose')).not.toContainText('Beds: 3');
  await expect(page.locator('.prose a', { hasText: 'Book a tour' })).toHaveCount(0);
  await expect(page.locator('aside.more h2')).toHaveText('More properties');
});

test('Hearth listing without a button books through the viewing page; a sold one has no button', async ({ page }) => {
  await page.goto('/post/hearth-river-flat');
  await expect(page.locator('.listing-box .listing-price strong')).toHaveText('$1,800 / month');
  await expect(page.locator('.listing-box a.btn', { hasText: 'Book a viewing' })).toHaveAttribute('href', '/viewing?property=hearth-river-flat');
  await page.goto('/post/hearth-hill-cottage');
  await expect(page.locator('.listing-box a.btn')).toHaveCount(0);
  await expect(page.locator('.listing-box')).toContainText('no longer available');
});

test('Hearth valuation page has no valuation band', async ({ page }) => {
  await page.goto('/valuation');
  await expect(page.locator('main#main')).toContainText('HEARTH-VALUATION-BODY');
  await expect(page.locator('.valuation-band')).toHaveCount(0);
});

test('Hearth dark mode keeps readable colours', async ({ browser }, testInfo) => {
  const context = await browser.newContext({ colorScheme: 'dark' });
  const page = await context.newPage();
  await page.goto(`${process.env.MAYO_E2E_URL}/post/hearth-mill-lane-house`);
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgb(10, 20, 24)');
  await expectAccessible(page, testInfo);
  await context.close();
});
