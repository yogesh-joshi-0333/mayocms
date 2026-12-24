import { cpSync, existsSync, mkdirSync, symlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test, expect, request, type APIRequestContext } from '@playwright/test';
import { expectAccessible } from './helpers';

// The free Counter shop starter theme (free-themes/counter) installs into the site's themes folder like an
// upload, builds on activation, and renders home ("Shop now" to the shop category, "Our story", the
// promises row, "New in" product cards with prices, journal posts without the products), the shop
// category, a product (price, sale, buy button from its button block; the order page fallback; sold out),
// a journal post, a page, search and 404 with one h1, its own stylesheet, no inline scripts and no
// serious axe violations (light and dark).

let api: APIRequestContext;

async function ok(res: Awaited<ReturnType<APIRequestContext['post']>>, what: string) {
  if (!res.ok()) throw new Error(`${what}: ${res.status()} ${await res.text()}`);
  return res.json();
}

const text = (t: string) => ({ type: 'paragraph', content: [{ type: 'text', text: t }] });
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
  const shop = await term('category', 'Shop', 'shop');
  const journal = await term('category', 'Counter journal', 'counter-journal');
  const soldOut = await term('post_tag', 'Sold out', 'sold-out');
  const older = new Date(Date.now() - 120_000).toISOString();
  await ok(await api.post('/api/v1/content/post', {
    data: { title: 'Counter wool scarf', slug: 'counter-wool-scarf', excerpt: 'Soft and warm.', status: 'published', publishedAt: older, termIds: [shop],
      contentBlocks: [text('$18 (was $24)'), button('/pay/counter-scarf', 'Buy the scarf'), text('COUNTER-SCARF-DETAILS')] },
  }), 'scarf');
  await ok(await api.post('/api/v1/content/post', {
    data: { title: 'Counter clay mug', slug: 'counter-clay-mug', excerpt: 'Made by hand.', status: 'published', termIds: [shop],
      contentBlocks: [text('£12'), text('COUNTER-MUG-DETAILS')] },
  }), 'mug');
  await ok(await api.post('/api/v1/content/post', {
    data: { title: 'Counter linen bag', slug: 'counter-linen-bag', excerpt: 'Back soon.', status: 'published', publishedAt: older, termIds: [shop, soldOut],
      contentBlocks: [text('€30'), button('/pay/counter-bag', 'Buy now')] },
  }), 'bag');
  await ok(await api.post('/api/v1/content/post', {
    data: { title: 'Counter studio news', slug: 'counter-studio-news', excerpt: 'We moved.', status: 'published', termIds: [journal], contentBlocks: [text('COUNTER-NEWS-BODY')] },
  }), 'journal post');
  await ok(await api.post('/api/v1/content/page', { data: { title: 'Counter test page', slug: 'counter-test-page', status: 'published', contentBlocks: [text('COUNTER-PAGE-BODY')] } }), 'page');

  // The about, promises and order pages; a page that already exists is updated and left in place.
  const pages = (await ok(await api.get('/api/v1/content/page?limit=100'), 'list pages')) as { data: { items: Array<{ id: string; slug: string }> } };
  const upsert = async (slug: string, data: Record<string, unknown>) => {
    const existing = pages.data.items.find((p) => p.slug === slug);
    const res = (await ok(existing ? await api.patch(`/api/v1/content/page/${existing.id}`, { data }) : await api.post('/api/v1/content/page', { data: { ...data, slug } }), `${slug} page`)) as { data?: { post?: { id?: string } } };
    if (!existing && res.data?.post?.id) createdPages.push(res.data.post.id);
  };
  await upsert('about', { title: 'Our story', status: 'published', contentBlocks: [text('COUNTER-ABOUT-BODY')] });
  await upsert('promises', { title: 'Why shop with us', status: 'published', contentBlocks: [list('Free delivery — On orders over $50', 'Returns: 30 days')] });
  await upsert('order', { title: 'Order', status: 'published', contentBlocks: [text('Tell us what you would like.')] });

  cpSync(resolve(import.meta.dirname, '..', '..', '..', '..', 'free-themes', 'counter'), join(dirname(process.env.MAYO_E2E_STATE!), 'themes', 'counter'), { recursive: true });
  const themes = (await ok(await api.get('/api/v1/themes'), 'list themes')) as { data: Array<{ slug: string; type?: string }> | { items: Array<{ slug: string; type?: string }> } };
  const items = Array.isArray(themes.data) ? themes.data : themes.data.items;
  expect(items.find((t) => t.slug === 'counter')?.type).toBe('astro');
  await ok(await api.post('/api/v1/themes/counter/activate', { data: {} }), 'activate counter');
});

test.afterAll(async () => {
  // The pages and terms are Counter's own; take them away so later suites see the usual site.
  for (const id of createdPages) await api?.delete(`/api/v1/content/page/${id}`);
  for (const id of createdTerms) await api?.delete(`/api/v1/taxonomies/terms/${id}`);
  await api?.post('/api/v1/themes/default/activate', { data: {} });
  await api?.dispose();
});

test.use({ storageState: { cookies: [], origins: [] } });

for (const [name, path, status, body] of [
  ['home', '/', 200, 'Counter clay mug'],
  ['shop', '/category/shop', 200, 'Counter wool scarf'],
  ['product', '/post/counter-wool-scarf', 200, 'COUNTER-SCARF-DETAILS'],
  ['post', '/post/counter-studio-news', 200, 'COUNTER-NEWS-BODY'],
  ['page', '/counter-test-page', 200, 'COUNTER-PAGE-BODY'],
  ['search', '/search?q=Counter', 200, 'Counter studio news'],
  ['404', '/no-such-page-counter', 404, 'This page is not here'],
] as const) {
  test(`Counter ${name} renders`, async ({ page }, testInfo) => {
    const res = await page.goto(path);
    expect(res?.status()).toBe(status);
    await expect(page.locator('main#main')).toContainText(body);
    await expect(page.locator('h1')).toHaveCount(1);
    await expect(page.locator('link[href="/counter/counter.css"]')).toHaveCount(1);
    expect(await page.locator('script:not([src]):not([type="application/ld+json"])').count(), 'inline scripts').toBe(0);
    await expectAccessible(page, testInfo);
  });
}

test('Counter front page shows the shop buttons, promises, new products and journal posts', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.hero a', { hasText: 'Shop now' })).toHaveAttribute('href', '/category/shop');
  await expect(page.locator('.hero a', { hasText: 'Our story' })).toHaveAttribute('href', '/about');
  await expect(page.locator('.promise-list strong')).toHaveText(['Free delivery', 'Returns']);
  const newIn = page.locator('#new-in');
  await expect(newIn.locator('.tile-title').first()).toHaveText('Counter clay mug');
  const scarf = newIn.locator('.tile', { has: page.locator('.tile-title', { hasText: 'Counter wool scarf' }) });
  await expect(scarf.locator('.product-price')).toContainText('$18');
  await expect(scarf.locator('.product-price s')).toContainText('$24');
  await expect(scarf.locator('.badge-sale')).toHaveText('Sale');
  const bag = newIn.locator('.tile', { has: page.locator('.tile-title', { hasText: 'Counter linen bag' }) });
  await expect(bag.locator('.badge')).toHaveText('Sold out');
  // Products stay out of the journal.
  await expect(page.locator('#journal .tile-title', { hasText: 'Counter studio news' })).toHaveCount(1);
  await expect(page.locator('#journal .tile-title', { hasText: 'Counter clay mug' })).toHaveCount(0);
  // No mayo-faq plugin on this site: quotes are left out.
  await expect(page.locator('.quotes')).toHaveCount(0);
});

test('Counter product page shows the price, the buy button and the details once', async ({ page }) => {
  await page.goto('/post/counter-wool-scarf');
  await expect(page.locator('.product-box .product-price strong')).toHaveText('$18');
  await expect(page.locator('.product-box .product-price s')).toContainText('$24');
  const buy = page.locator('.product-box a.btn');
  await expect(buy).toHaveAttribute('href', '/pay/counter-scarf');
  await expect(buy).toContainText('Buy the scarf');
  // The price line and the button are not repeated under Details.
  await expect(page.locator('.product-details')).toContainText('COUNTER-SCARF-DETAILS');
  await expect(page.locator('.product-details')).not.toContainText('was $24');
  await expect(page.locator('.product-details a', { hasText: 'Buy the scarf' })).toHaveCount(0);
  await expect(page.locator('aside.more h2')).toHaveText('You may also like');
});

test('Counter product without a button orders through the order page; sold out disables buying', async ({ page }) => {
  await page.goto('/post/counter-clay-mug');
  await expect(page.locator('.product-box a.btn', { hasText: 'Order' })).toHaveAttribute('href', '/order?product=counter-clay-mug');
  await page.goto('/post/counter-linen-bag');
  await expect(page.locator('.product-box .sold-out')).toHaveText('Sold out');
  await expect(page.locator('.product-box button.btn')).toBeDisabled();
  await expect(page.locator('.product-box a.btn')).toHaveCount(0);
});

test('Counter dark mode keeps readable colours', async ({ browser }, testInfo) => {
  const context = await browser.newContext({ colorScheme: 'dark' });
  const page = await context.newPage();
  await page.goto(`${process.env.MAYO_E2E_URL}/post/counter-wool-scarf`);
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgb(18, 11, 13)');
  await expectAccessible(page, testInfo);
  await context.close();
});
