import { cpSync, existsSync, mkdirSync, symlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test, expect, request, type APIRequestContext } from '@playwright/test';
import { expectAccessible } from './helpers';

// The free Beacon landing page theme (free-themes/beacon) installs into the site's themes folder like an
// upload, builds on activation, and renders home (headline with "Get started" to the `signup` page and
// "See pricing", feature cards from the `features` page, plan cards from the `pricing` page, post cards),
// the pricing page as plans, a post, a page, a category archive, search and 404 with one h1, its own
// stylesheet, no inline scripts and no serious axe violations (light and dark). The "Ready to start?"
// band shows on every page except the `signup` page.

let api: APIRequestContext;

async function ok(res: Awaited<ReturnType<APIRequestContext['post']>>, what: string) {
  if (!res.ok()) throw new Error(`${what}: ${res.status()} ${await res.text()}`);
  return res.json();
}

const text = (t: string) => ({ type: 'paragraph', content: [{ type: 'text', text: t }] });

const heading = (t: string) => ({ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: t }] });

const list = (...items: string[]) => ({ type: 'bulletList', content: items.map((i) => ({ type: 'listItem', content: [text(i)] })) });

const created: string[] = [];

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
  const cat = (await ok(await api.post('/api/v1/taxonomies/category/terms', { data: { name: 'Beacon news', slug: 'beacon-news' } }), 'category')) as { data: { term: { id: string } } };
  const ids = [cat.data.term.id];
  await ok(await api.post('/api/v1/content/post', {
    data: { title: 'Beacon older update', slug: 'beacon-older-update', excerpt: 'Exports are here.', status: 'published', publishedAt: new Date(Date.now() - 60_000).toISOString(), contentBlocks: [text('BEACON-OLDER-BODY')], termIds: ids },
  }), 'older post');
  await ok(await api.post('/api/v1/content/post', {
    data: { title: 'Beacon launch day', slug: 'beacon-launch-day', excerpt: 'Version one is out.', status: 'published', contentBlocks: [text('BEACON-NEW-BODY')], termIds: ids },
  }), 'new post');
  await ok(await api.post('/api/v1/content/page', { data: { title: 'Beacon test page', slug: 'beacon-test-page', status: 'published', contentBlocks: [text('BEACON-PAGE-BODY')] } }), 'page');

  // The features, pricing and signup pages; a page that already exists is updated and left in place.
  const pages = (await ok(await api.get('/api/v1/content/page?limit=100'), 'list pages')) as { data: { items: Array<{ id: string; slug: string }> } };
  const upsert = async (slug: string, data: Record<string, unknown>) => {
    const existing = pages.data.items.find((p) => p.slug === slug);
    const res = (await ok(existing ? await api.patch(`/api/v1/content/page/${existing.id}`, { data }) : await api.post('/api/v1/content/page', { data: { ...data, slug } }), `${slug} page`)) as { data?: { post?: { id?: string } } };
    // Only a page this suite created is removed again afterwards.
    if (!existing && res.data?.post?.id) created.push(res.data.post.id);
  };
  await upsert('features', {
    title: 'Why teams pick it',
    excerpt: 'BEACON-FEATURES-LINE',
    status: 'published',
    contentBlocks: [heading('Sends itself'), text('Set the date once.'), heading('Clear reports'), text('See what is paid.')],
  });
  await upsert('pricing', {
    title: 'Pricing',
    excerpt: 'BEACON-PRICING-LINE',
    status: 'published',
    contentBlocks: [heading('Starter'), text('Free'), text('For one person.'), list('3 projects'), heading('Pro (popular)'), text('$19 / month'), list('Unlimited projects', 'Priority support')],
  });
  await upsert('signup', { title: 'Sign up', excerpt: 'BEACON-START-LINE', status: 'published', contentBlocks: [text('Create your account.')] });

  cpSync(resolve(import.meta.dirname, '..', '..', '..', '..', 'free-themes', 'beacon'), join(dirname(process.env.MAYO_E2E_STATE!), 'themes', 'beacon'), { recursive: true });
  const themes = (await ok(await api.get('/api/v1/themes'), 'list themes')) as { data: Array<{ slug: string; type?: string }> | { items: Array<{ slug: string; type?: string }> } };
  const items = Array.isArray(themes.data) ? themes.data : themes.data.items;
  expect(items.find((t) => t.slug === 'beacon')?.type).toBe('astro');
  await ok(await api.post('/api/v1/themes/beacon/activate', { data: {} }), 'activate beacon');
});

test.afterAll(async () => {
  // The features, pricing and signup pages are Beacon's own; take them away so later suites see the usual pages.
  for (const id of created) await api?.delete(`/api/v1/content/page/${id}`);
  await api?.post('/api/v1/themes/default/activate', { data: {} });
  await api?.dispose();
});

test.use({ storageState: { cookies: [], origins: [] } });

for (const [name, path, status, body] of [
  ['home', '/', 200, 'Beacon launch day'],
  ['pricing', '/pricing', 200, 'Unlimited projects'],
  ['post', '/post/beacon-older-update', 200, 'BEACON-OLDER-BODY'],
  ['page', '/beacon-test-page', 200, 'BEACON-PAGE-BODY'],
  ['category', '/category/beacon-news', 200, 'Beacon older update'],
  ['search', '/search?q=Beacon', 200, 'Beacon launch day'],
  ['404', '/no-such-page-beacon', 404, 'This page is not here'],
] as const) {
  test(`Beacon ${name} renders`, async ({ page }, testInfo) => {
    const res = await page.goto(path);
    expect(res?.status()).toBe(status);
    await expect(page.locator('main#main')).toContainText(body);
    await expect(page.locator('h1')).toHaveCount(1);
    await expect(page.locator('link[href="/beacon/beacon.css"]')).toHaveCount(1);
    expect(await page.locator('script:not([src]):not([type="application/ld+json"])').count(), 'inline scripts').toBe(0);
    await expectAccessible(page, testInfo);
  });
}

test('Beacon front page shows the start buttons, features, plans and post cards', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.hero a', { hasText: 'Get started' })).toHaveAttribute('href', '/signup');
  await expect(page.locator('.hero a', { hasText: 'See pricing' })).toHaveAttribute('href', '/pricing');
  await expect(page.locator('.site-header a.nav-cta')).toHaveAttribute('href', '/signup');
  await expect(page.locator('.features h2')).toHaveText('Why teams pick it');
  await expect(page.locator('.features .section-lede')).toHaveText('BEACON-FEATURES-LINE');
  await expect(page.locator('.features .feature-title')).toHaveText(['Sends itself', 'Clear reports']);
  await expect(page.locator('.features .feature-text').first()).toHaveText('Set the date once.');
  await expect(page.locator('.pricing .plan-name')).toHaveText(['Starter', 'Pro']);
  await expect(page.locator('.pricing .plan-featured .plan-badge')).toHaveText('Most popular');
  await expect(page.locator('.pricing .plan-featured .plan-amount')).toHaveText('$19');
  await expect(page.locator('.pricing .plan-featured .plan-period')).toContainText('month');
  await expect(page.locator('.pricing .plan-featured a')).toHaveAttribute('href', '/signup');
  const card = page.locator('.news .tile', { has: page.locator('.tile-title', { hasText: 'Beacon launch day' }) });
  await expect(card.locator('.tile-excerpt')).toHaveText('Version one is out.');
  await expect(card.locator('.tile-mark')).toHaveText('BL');
  // No mayo-faq plugin on this site: quotes and questions are left out.
  await expect(page.locator('.quotes')).toHaveCount(0);
  await expect(page.locator('.questions')).toHaveCount(0);
  await expect(page.locator('.start-band')).toContainText('BEACON-START-LINE');
});

test('Beacon pricing page shows the plans with a start button each', async ({ page }) => {
  await page.goto('/pricing');
  await expect(page.locator('main h1')).toHaveText('Pricing');
  await expect(page.locator('.pricing-page .lede')).toHaveText('BEACON-PRICING-LINE');
  await expect(page.locator('.pricing-page h2.plan-name')).toHaveText(['Starter', 'Pro']);
  await expect(page.locator('.pricing-page .plan').first().locator('.plan-amount')).toHaveText('Free');
  await expect(page.locator('.pricing-page .plan').first().locator('.plan-features li')).toHaveText(['3 projects']);
  await expect(page.locator('.pricing-page .plan a', { hasText: 'Get started' })).toHaveCount(2);
});

test('Beacon shows the start band everywhere except on the signup page', async ({ page }) => {
  await page.goto('/post/beacon-older-update');
  await expect(page.locator('.start-band a', { hasText: 'Get started' })).toHaveAttribute('href', '/signup');
  await expect(page.locator('aside.more h2')).toHaveText('More from the blog');
  await expect(page.locator('aside.more .tile-title')).toContainText(['Beacon launch day']);
  await page.goto('/signup');
  await expect(page.locator('.start-band')).toHaveCount(0);
  await expect(page.locator('.site-header a.nav-cta')).toHaveAttribute('aria-current', 'page');
});

test('Beacon dark mode keeps readable colours', async ({ browser }, testInfo) => {
  const context = await browser.newContext({ colorScheme: 'dark' });
  const page = await context.newPage();
  await page.goto(`${process.env.MAYO_E2E_URL}/`);
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgb(17, 12, 9)');
  await expectAccessible(page, testInfo);
  await context.close();
});
