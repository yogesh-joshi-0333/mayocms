import { cpSync, existsSync, mkdirSync, symlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test, expect, request, type APIRequestContext } from '@playwright/test';
import sharp from 'sharp';
import { expectAccessible } from './helpers';

// The free Loupe photography theme (free-themes/loupe) installs into the site's themes folder like an
// upload, builds on activation, and renders home (the newest photo as the lead, the photo wall with
// collections and "N photos", the prints band), a collection, a photo page (stage photo, shot details
// from "Label: value" lines hidden in the text, "More from <collection>", the full-screen viewer with
// keyboard steps and focus return), a page, search and 404 with one h1, its own stylesheet, no inline
// scripts and no serious axe violations (light and dark).

let api: APIRequestContext;

async function ok(res: Awaited<ReturnType<APIRequestContext['post']>>, what: string) {
  if (!res.ok()) throw new Error(`${what}: ${res.status()} ${await res.text()}`);
  return res.json();
}

const text = (...lines: string[]) => ({ type: 'paragraph', content: lines.flatMap((l, i) => (i > 0 ? [{ type: 'hardBreak' }, { type: 'text', text: l }] : [{ type: 'text', text: l }])) });
const image = (src: string, alt: string) => ({ type: 'image', attrs: { src, alt } });
const gallery = (...images: Array<{ url: string; alt: string }>) => ({ type: 'gallery', attrs: { images } });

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

async function photo(name: string, background: string): Promise<{ id: string; url: string }> {
  const buffer = await sharp({ create: { width: 64, height: 40, channels: 3, background } }).png().toBuffer();
  const res = (await ok(await api.post('/api/v1/media/upload', { multipart: { file: { name, mimeType: 'image/png', buffer } } }), `upload ${name}`)) as { data: { id: string; url: string } };
  return res.data;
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
  const street = await term('category', 'Loupe street', 'loupe-street');
  const [cover, second, third] = await Promise.all([photo('loupe-cover.png', '#334455'), photo('loupe-two.png', '#775533'), photo('loupe-three.png', '#335577')]);
  // One second older than the lead, but newer than the posts of earlier suites (so it stays on page 1).
  const older = new Date(Date.now() - 1_000).toISOString();
  await ok(await api.post('/api/v1/content/post', {
    data: { title: 'Loupe market morning', slug: 'loupe-market-morning', excerpt: 'Stalls opening at six.', status: 'published', publishedAt: older, termIds: [street], featuredImageId: cover.id,
      // The featured image is also the first picture: post lists do not carry the featured image yet
      // (docs/TASKS.md), so the wall counts the pictures in the text; the photo page drops the repeat.
      contentBlocks: [
        image(cover.url, ''),
        text('LOUPE-MARKET-BODY'),
        text('Camera: Fujifilm X-T5', 'Lens: 35mm', 'ISO: 400'),
        text('Place: Lisbon'),
        image(second.url, 'Fish stall'),
        gallery({ url: third.url, alt: 'Flower crates' }),
      ] },
  }), 'market photo');
  // Newest post with a picture: the lead photo on the home page.
  await ok(await api.post('/api/v1/content/post', {
    data: { title: 'Loupe harbour fog', slug: 'loupe-harbour-fog', excerpt: 'Boats in the mist.', status: 'published', termIds: [street], featuredImageId: second.id, contentBlocks: [image(second.url, 'Boats'), text('LOUPE-HARBOUR-BODY')] },
  }), 'harbour photo');
  await ok(await api.post('/api/v1/content/page', { data: { title: 'Loupe test page', slug: 'loupe-test-page', status: 'published', contentBlocks: [text('LOUPE-PAGE-BODY')] } }), 'page');

  // The prints page; a page that already exists is updated and left in place.
  const pages = (await ok(await api.get('/api/v1/content/page?limit=100'), 'list pages')) as { data: { items: Array<{ id: string; slug: string }> } };
  const existing = pages.data.items.find((p) => p.slug === 'prints');
  const data = { title: 'Prints and sessions', excerpt: 'LOUPE-PRINTS-LINE', status: 'published', contentBlocks: [text('LOUPE-PRINTS-BODY')] };
  const res = (await ok(existing ? await api.patch(`/api/v1/content/page/${existing.id}`, { data }) : await api.post('/api/v1/content/page', { data: { ...data, slug: 'prints' } }), 'prints page')) as { data?: { post?: { id?: string } } };
  if (!existing && res.data?.post?.id) createdPages.push(res.data.post.id);

  cpSync(resolve(import.meta.dirname, '..', '..', '..', '..', 'free-themes', 'loupe'), join(dirname(process.env.MAYO_E2E_STATE!), 'themes', 'loupe'), { recursive: true });
  const themes = (await ok(await api.get('/api/v1/themes'), 'list themes')) as { data: Array<{ slug: string; type?: string }> | { items: Array<{ slug: string; type?: string }> } };
  const items = Array.isArray(themes.data) ? themes.data : themes.data.items;
  expect(items.find((t) => t.slug === 'loupe')?.type).toBe('astro');
  await ok(await api.post('/api/v1/themes/loupe/activate', { data: {} }), 'activate loupe');
});

test.afterAll(async () => {
  // The pages and terms are Loupe's own; take them away so later suites see the usual site.
  for (const id of createdPages) await api?.delete(`/api/v1/content/page/${id}`);
  for (const id of createdTerms) await api?.delete(`/api/v1/taxonomies/terms/${id}`);
  await api?.post('/api/v1/themes/default/activate', { data: {} });
  await api?.dispose();
});

test.use({ storageState: { cookies: [], origins: [] } });

for (const [name, path, status, body] of [
  ['home', '/', 200, 'Loupe market morning'],
  ['collection', '/category/loupe-street', 200, 'Loupe harbour fog'],
  ['photo', '/post/loupe-market-morning', 200, 'LOUPE-MARKET-BODY'],
  ['page', '/loupe-test-page', 200, 'LOUPE-PAGE-BODY'],
  ['search', '/search?q=Loupe', 200, 'Loupe market morning'],
  ['404', '/no-such-page-loupe', 404, 'This page is not here'],
] as const) {
  test(`Loupe ${name} renders`, async ({ page }, testInfo) => {
    const res = await page.goto(path);
    expect(res?.status()).toBe(status);
    await expect(page.locator('main#main')).toContainText(body);
    await expect(page.locator('h1')).toHaveCount(1);
    await expect(page.locator('link[href="/loupe/loupe.css"]')).toHaveCount(1);
    expect(await page.locator('script:not([src]):not([type="application/ld+json"])').count(), 'inline scripts').toBe(0);
    await expectAccessible(page, testInfo);
  });
}

test('Loupe front page leads with the newest photo, then the wall, collections and the prints band', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.lead .lead-title a')).toHaveText('Loupe harbour fog');
  await expect(page.locator('.lead .lead-photo')).toHaveAttribute('src', /\.(png|webp)/);
  // The lead is not repeated on the wall.
  await expect(page.locator('.wall .tile-title', { hasText: 'Loupe harbour fog' })).toHaveCount(0);
  const market = page.locator('.wall .tile', { has: page.locator('.tile-title', { hasText: 'Loupe market morning' }) });
  await expect(market.locator('.tile-count')).toHaveText('3 photos');
  await expect(market.locator('.tile-meta')).toContainText('Loupe street');
  await expect(page.locator('nav.collections a', { hasText: 'Loupe street' })).toHaveAttribute('href', '/category/loupe-street');
  await expect(page.locator('.band')).toContainText('LOUPE-PRINTS-LINE');
  await expect(page.locator('.band a.btn')).toHaveAttribute('href', '/prints');
});

test('Loupe photo page shows the stage photo, shot details once and more from the collection', async ({ page }) => {
  await page.goto('/post/loupe-market-morning');
  await expect(page.locator('.stage .stage-photo')).toHaveCount(1);
  await expect(page.locator('.article-head .kicker a')).toHaveAttribute('href', '/category/loupe-street');
  const shot = page.locator('dl.shot');
  await expect(shot.locator('dt')).toHaveText(['Camera', 'Lens', 'ISO', 'Place', 'Published']);
  await expect(shot.locator('dd').first()).toHaveText('Fujifilm X-T5');
  await expect(page.locator('.prose')).toContainText('LOUPE-MARKET-BODY');
  await expect(page.locator('.prose')).not.toContainText('Camera:');
  await expect(page.locator('aside.more h2')).toHaveText('More from Loupe street');
  await expect(page.locator('aside.more .tile-title', { hasText: 'Loupe harbour fog' })).toHaveCount(1);
  await expect(page.locator('.band')).toContainText('LOUPE-PRINTS-LINE');
});

test('Loupe viewer opens a photo full screen, steps with the arrow keys and gives focus back', async ({ page }) => {
  await page.goto('/post/loupe-market-morning');
  const openers = page.locator('[data-lightbox] button.lightbox-open');
  await expect(openers).toHaveCount(3);
  await openers.nth(1).click();
  const dialog = page.locator('dialog.lightbox');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.lightbox-count')).toHaveText('Photo 2 of 3');
  await expect(dialog.locator('.lightbox-caption')).toHaveText('Fish stall');
  await page.keyboard.press('ArrowRight');
  await expect(dialog.locator('.lightbox-count')).toHaveText('Photo 3 of 3');
  await expect(dialog.locator('.lightbox-photo')).toHaveAttribute('alt', 'Flower crates');
  await page.keyboard.press('ArrowRight');
  await expect(dialog.locator('.lightbox-count')).toHaveText('Photo 1 of 3');
  await page.keyboard.press('ArrowLeft');
  await expect(dialog.locator('.lightbox-count')).toHaveText('Photo 3 of 3');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(openers.nth(1)).toBeFocused();
});

test('Loupe prints page has no prints band of its own', async ({ page }) => {
  await page.goto('/prints');
  await expect(page.locator('main#main')).toContainText('LOUPE-PRINTS-BODY');
  await expect(page.locator('.band')).toHaveCount(0);
});

test('Loupe dark mode keeps readable colours', async ({ browser }, testInfo) => {
  const context = await browser.newContext({ colorScheme: 'dark' });
  const page = await context.newPage();
  await page.goto(`${process.env.MAYO_E2E_URL}/post/loupe-market-morning`);
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgb(14, 13, 13)');
  await expectAccessible(page, testInfo);
  await context.close();
});
