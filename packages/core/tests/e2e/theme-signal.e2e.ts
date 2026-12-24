import { cpSync, existsSync, mkdirSync, symlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test, expect, request, type APIRequestContext } from '@playwright/test';
import { expectAccessible } from './helpers';

// The free Signal agency theme (free-themes/signal) installs into the site's themes folder like an
// upload, builds on activation, and renders home (introduction with "Start a project", "What we do"
// from the `services` page, case study cards), a case study, a page, a category archive, search and 404
// with one h1, its own stylesheet, no inline scripts and no serious axe violations (light and dark). The
// contact band shows on every page except the contact page.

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
  const type = (await ok(await api.post('/api/v1/taxonomies/category/terms', { data: { name: 'Signal branding', slug: 'signal-branding' } }), 'category')) as { data: { term: { id: string } } };
  const ids = [type.data.term.id];
  await ok(await api.post('/api/v1/content/post', {
    data: { title: 'Signal older study', slug: 'signal-older-study', excerpt: 'A rebrand for a bakery.', status: 'published', publishedAt: new Date(Date.now() - 60_000).toISOString(), contentBlocks: [text('SIGNAL-OLDER-BODY')], termIds: ids },
  }), 'older post');
  await ok(await api.post('/api/v1/content/post', {
    data: { title: 'Signal new study', slug: 'signal-new-study', excerpt: 'A new website in six weeks.', status: 'published', contentBlocks: [text('SIGNAL-NEW-BODY')], termIds: ids },
  }), 'new post');
  await ok(await api.post('/api/v1/content/page', { data: { title: 'Signal test page', slug: 'signal-test-page', status: 'published', contentBlocks: [text('SIGNAL-PAGE-BODY')] } }), 'page');

  // The contact page (a fresh install already has one) and a services page with a row of columns.
  const pages = (await ok(await api.get('/api/v1/content/page?limit=100'), 'list pages')) as { data: { items: Array<{ id: string; slug: string }> } };
  const upsert = async (slug: string, data: Record<string, unknown>) => {
    const existing = pages.data.items.find((p) => p.slug === slug);
    await ok(existing ? await api.patch(`/api/v1/content/page/${existing.id}`, { data }) : await api.post('/api/v1/content/page', { data: { ...data, slug } }), `${slug} page`);
  };
  await upsert('contact', { title: 'Contact', excerpt: 'SIGNAL-CONTACT-LINE', status: 'published' });
  await upsert('services', {
    title: 'Services',
    status: 'published',
    contentBlocks: [{ type: 'columns', attrs: { columns: 2, items: ['Brand identity: logos and voice.', 'Websites: fast and accessible.'] } }],
  });

  cpSync(resolve(import.meta.dirname, '..', '..', '..', '..', 'free-themes', 'signal'), join(dirname(process.env.MAYO_E2E_STATE!), 'themes', 'signal'), { recursive: true });
  const list = (await ok(await api.get('/api/v1/themes'), 'list themes')) as { data: Array<{ slug: string; type?: string }> | { items: Array<{ slug: string; type?: string }> } };
  const items = Array.isArray(list.data) ? list.data : list.data.items;
  expect(items.find((t) => t.slug === 'signal')?.type).toBe('astro');
  await ok(await api.post('/api/v1/themes/signal/activate', { data: {} }), 'activate signal');
});

test.afterAll(async () => {
  await api?.post('/api/v1/themes/default/activate', { data: {} });
  await api?.dispose();
});

test.use({ storageState: { cookies: [], origins: [] } });

for (const [name, path, status, body] of [
  ['home', '/', 200, 'Signal new study'],
  ['case study', '/post/signal-older-study', 200, 'SIGNAL-OLDER-BODY'],
  ['page', '/signal-test-page', 200, 'SIGNAL-PAGE-BODY'],
  ['category', '/category/signal-branding', 200, 'Signal older study'],
  ['search', '/search?q=Signal', 200, 'Signal new study'],
  ['404', '/no-such-page-signal', 404, 'This page is not here'],
] as const) {
  test(`Signal ${name} renders`, async ({ page }, testInfo) => {
    const res = await page.goto(path);
    expect(res?.status()).toBe(status);
    await expect(page.locator('main#main')).toContainText(body);
    await expect(page.locator('h1')).toHaveCount(1);
    await expect(page.locator('link[href="/signal/signal.css"]')).toHaveCount(1);
    expect(await page.locator('script:not([src]):not([type="application/ld+json"])').count(), 'inline scripts').toBe(0);
    await expectAccessible(page, testInfo);
  });
}

test('Signal front page shows the call to action, services and case study cards', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.hero a', { hasText: 'Start a project' })).toHaveAttribute('href', '/contact');
  await expect(page.locator('.site-header a.nav-cta')).toHaveAttribute('href', '/contact');
  await expect(page.locator('.services h2')).toHaveText('What we do');
  await expect(page.locator('.services .blk-column')).toHaveText(['Brand identity: logos and voice.', 'Websites: fast and accessible.']);
  const card = page.locator('.work .tile', { has: page.locator('.tile-title', { hasText: 'Signal new study' }) });
  await expect(card.locator('.tile-meta')).toContainText('Signal branding');
  await expect(card.locator('.tile-excerpt')).toHaveText('A new website in six weeks.');
  await expect(card.locator('.tile-mark')).toHaveText('SN');
  // No mayo-faq plugin on this site: the quotes section is left out.
  await expect(page.locator('.quotes')).toHaveCount(0);
  await expect(page.locator('.cta-band')).toContainText('SIGNAL-CONTACT-LINE');
});

test('Signal shows the contact band everywhere except on the contact page', async ({ page }) => {
  await page.goto('/post/signal-older-study');
  await expect(page.locator('.cta-band a')).toHaveAttribute('href', '/contact');
  await expect(page.locator('aside.more h2')).toHaveText('More case studies');
  await expect(page.locator('aside.more .tile-title')).toContainText(['Signal new study']);
  await page.goto('/contact');
  await expect(page.locator('.cta-band')).toHaveCount(0);
  await expect(page.locator('.site-header a.nav-cta')).toHaveAttribute('aria-current', 'page');
});

test('Signal dark mode keeps readable colours', async ({ browser }, testInfo) => {
  const context = await browser.newContext({ colorScheme: 'dark' });
  const page = await context.newPage();
  await page.goto(`${process.env.MAYO_E2E_URL}/`);
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgb(15, 14, 20)');
  await expectAccessible(page, testInfo);
  await context.close();
});
