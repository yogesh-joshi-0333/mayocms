import { cpSync, existsSync, mkdirSync, symlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test, expect, request, type APIRequestContext } from '@playwright/test';
import { expectAccessible } from './helpers';

// The free Kindred nonprofit theme (free-themes/kindred) installs into the site's themes folder like an
// upload, builds on activation, and renders home ("Donate" to the `donate` page and "Get involved" to the
// `get-involved` page, impact figures from the `impact` page, programme cards from the `programs` page,
// "Ways to give" with the donate page's amounts linking to its first button with ?amount=, "News"), the
// donate page as amount cards (the amount list left out of the body), a post, a page, a category archive,
// search and 404 with one h1, its own stylesheet, no inline scripts and no serious axe violations (light
// and dark). The "Support our work" band shows on every page except the donate page.

let api: APIRequestContext;

async function ok(res: Awaited<ReturnType<APIRequestContext['post']>>, what: string) {
  if (!res.ok()) throw new Error(`${what}: ${res.status()} ${await res.text()}`);
  return res.json();
}

const text = (t: string) => ({ type: 'paragraph', content: [{ type: 'text', text: t }] });

const heading = (t: string) => ({ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: t }] });

const list = (...items: string[]) => ({ type: 'bulletList', content: items.map((i) => ({ type: 'listItem', content: [text(i)] })) });

const button = (url: string, label: string) => ({ type: 'button', attrs: { url, label, style: 'primary' } });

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
  const cat = (await ok(await api.post('/api/v1/taxonomies/category/terms', { data: { name: 'Kindred field notes', slug: 'kindred-field-notes' } }), 'category')) as { data: { term: { id: string } } };
  // Published now (no back-dated time): earlier suites leave many newer posts, and the home page lists only
  // the newest page of posts.
  await ok(await api.post('/api/v1/content/post', {
    data: { title: 'Kindred well opening', slug: 'kindred-well-opening', excerpt: 'A new well.', status: 'published', contentBlocks: [text('KINDRED-POST-BODY')], termIds: [cat.data.term.id] },
  }), 'post');
  await ok(await api.post('/api/v1/content/page', { data: { title: 'Kindred test page', slug: 'kindred-test-page', status: 'published', contentBlocks: [text('KINDRED-PAGE-BODY')] } }), 'page');

  // The donate, impact, programs and get-involved pages; a page that already exists is updated and left in place.
  const pages = (await ok(await api.get('/api/v1/content/page?limit=100'), 'list pages')) as { data: { items: Array<{ id: string; slug: string }> } };
  const upsert = async (slug: string, data: Record<string, unknown>) => {
    const existing = pages.data.items.find((p) => p.slug === slug);
    const res = (await ok(existing ? await api.patch(`/api/v1/content/page/${existing.id}`, { data }) : await api.post('/api/v1/content/page', { data: { ...data, slug } }), `${slug} page`)) as { data?: { post?: { id?: string } } };
    // Only a page this suite created is removed again afterwards.
    if (!existing && res.data?.post?.id) created.push(res.data.post.id);
  };
  await upsert('donate', {
    title: 'Donate',
    excerpt: 'KINDRED-DONATE-LINE',
    status: 'published',
    contentBlocks: [text('KINDRED-DONATE-BODY'), list('$25 — School books for one child', '$50 — A water filter'), button('/pay/kindred', 'Give now')],
  });
  await upsert('impact', { title: 'Our impact', excerpt: 'KINDRED-IMPACT-LINE', status: 'published', contentBlocks: [list('12,400 meals served', 'Volunteers: 1,200', 'Lots of smiles')] });
  await upsert('programs', { title: 'Our work', status: 'published', contentBlocks: [heading('Clean water'), text('Wells in 12 villages.'), heading('Schools'), text('Books and teachers.')] });
  await upsert('get-involved', { title: 'Get involved', status: 'published', contentBlocks: [text('Volunteer with us.')] });

  cpSync(resolve(import.meta.dirname, '..', '..', '..', '..', 'free-themes', 'kindred'), join(dirname(process.env.MAYO_E2E_STATE!), 'themes', 'kindred'), { recursive: true });
  const themes = (await ok(await api.get('/api/v1/themes'), 'list themes')) as { data: Array<{ slug: string; type?: string }> | { items: Array<{ slug: string; type?: string }> } };
  const items = Array.isArray(themes.data) ? themes.data : themes.data.items;
  expect(items.find((t) => t.slug === 'kindred')?.type).toBe('astro');
  await ok(await api.post('/api/v1/themes/kindred/activate', { data: {} }), 'activate kindred');
});

test.afterAll(async () => {
  // The donate, impact, programs and get-involved pages are Kindred's own; take them away so later suites see the usual pages.
  for (const id of created) await api?.delete(`/api/v1/content/page/${id}`);
  await api?.post('/api/v1/themes/default/activate', { data: {} });
  await api?.dispose();
});

test.use({ storageState: { cookies: [], origins: [] } });

for (const [name, path, status, body] of [
  ['home', '/', 200, 'Kindred well opening'],
  ['donate', '/donate', 200, 'KINDRED-DONATE-BODY'],
  ['post', '/post/kindred-well-opening', 200, 'KINDRED-POST-BODY'],
  ['page', '/kindred-test-page', 200, 'KINDRED-PAGE-BODY'],
  ['category', '/category/kindred-field-notes', 200, 'Kindred well opening'],
  ['search', '/search?q=Kindred', 200, 'Kindred well opening'],
  ['404', '/no-such-page-kindred', 404, 'This page is not here'],
] as const) {
  test(`Kindred ${name} renders`, async ({ page }, testInfo) => {
    const res = await page.goto(path);
    expect(res?.status()).toBe(status);
    await expect(page.locator('main#main')).toContainText(body);
    await expect(page.locator('h1')).toHaveCount(1);
    await expect(page.locator('link[href="/kindred/kindred.css"]')).toHaveCount(1);
    expect(await page.locator('script:not([src]):not([type="application/ld+json"])').count(), 'inline scripts').toBe(0);
    await expectAccessible(page, testInfo);
  });
}

test('Kindred front page shows donate and get involved, impact, programmes, gift amounts and news', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.hero a', { hasText: 'Donate' })).toHaveAttribute('href', '/donate');
  await expect(page.locator('.hero a', { hasText: 'Get involved' })).toHaveAttribute('href', '/get-involved');
  await expect(page.locator('.site-header a.nav-cta')).toHaveAttribute('href', '/donate');
  await expect(page.locator('.impact .section-lede')).toHaveText('KINDRED-IMPACT-LINE');
  await expect(page.locator('.impact .figure-value')).toHaveText(['12,400', '1,200']);
  await expect(page.locator('.impact .figure-label')).toHaveText(['meals served', 'Volunteers']);
  await expect(page.locator('.programmes .card-title')).toHaveText(['Clean water', 'Schools']);
  await expect(page.locator('.give .amount-value')).toHaveText(['$25', '$50']);
  await expect(page.locator('.give .amount a', { hasText: 'Give $25' })).toHaveAttribute('href', '/pay/kindred?amount=25');
  await expect(page.locator('.give .amount-other a')).toHaveAttribute('href', '/pay/kindred');
  await expect(page.locator('.news .tile-title', { hasText: 'Kindred well opening' })).toHaveCount(1);
  // No mayo-faq or mayo-events plugin on this site: stories, questions and events are left out.
  await expect(page.locator('.quotes')).toHaveCount(0);
  await expect(page.locator('.questions')).toHaveCount(0);
  await expect(page.locator('.events')).toHaveCount(0);
  await expect(page.locator('.donate-band')).toContainText('KINDRED-DONATE-LINE');
});

test('Kindred donate page shows the amounts as cards and the rest of the page without the amount list', async ({ page }) => {
  await page.goto('/donate');
  await expect(page.locator('main h1')).toHaveText('Donate');
  await expect(page.locator('.donate-page .lede')).toHaveText('KINDRED-DONATE-LINE');
  await expect(page.locator('.donate-page h2.amount-value')).toHaveText(['$25', '$50']);
  await expect(page.locator('.donate-page .amount a', { hasText: 'Give $50' })).toHaveAttribute('href', '/pay/kindred?amount=50');
  await expect(page.locator('.donate-page .prose')).toContainText('KINDRED-DONATE-BODY');
  await expect(page.locator('.donate-page .prose')).not.toContainText('School books for one child');
  await expect(page.locator('.donate-band')).toHaveCount(0);
  await expect(page.locator('.site-header a.nav-cta')).toHaveAttribute('aria-current', 'page');
});

test('Kindred shows the donate band on other pages', async ({ page }) => {
  await page.goto('/post/kindred-well-opening');
  await expect(page.locator('.donate-band a', { hasText: 'Donate' })).toHaveAttribute('href', '/donate');
});

test('Kindred dark mode keeps readable colours', async ({ browser }, testInfo) => {
  const context = await browser.newContext({ colorScheme: 'dark' });
  const page = await context.newPage();
  await page.goto(`${process.env.MAYO_E2E_URL}/`);
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgb(10, 23, 24)');
  await expectAccessible(page, testInfo);
  await context.close();
});
