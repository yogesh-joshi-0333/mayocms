import { cpSync, existsSync, mkdirSync, symlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test, expect, request, type APIRequestContext } from '@playwright/test';
import { expectAccessible } from './helpers';

// The free Garland wedding theme (free-themes/garland) installs into the site's themes folder like an
// upload, builds on activation, and renders home (wedding facts from the `home` page, "RSVP" and "The day",
// our story, the day at a glance, the wedding party, "Plan your visit" cards, updates), the day's page as a
// timeline, the wedding party page, the RSVP page, the RSVP band (not on the RSVP page), a post, a page,
// search and 404 with one h1, its own stylesheet, no inline scripts and no serious axe violations (light
// and dark).

let api: APIRequestContext;

async function ok(res: Awaited<ReturnType<APIRequestContext['post']>>, what: string) {
  if (!res.ok()) throw new Error(`${what}: ${res.status()} ${await res.text()}`);
  return res.json();
}

const text = (...lines: string[]) => ({ type: 'paragraph', content: lines.flatMap((l, i) => (i > 0 ? [{ type: 'hardBreak' }, { type: 'text', text: l }] : [{ type: 'text', text: l }])) });
const heading = (t: string) => ({ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: t }] });
const list = (...items: string[]) => ({ type: 'bulletList', content: items.map((i) => ({ type: 'listItem', content: [text(i)] })) });

const createdPages: string[] = [];
const createdTerms: string[] = [];
let homeCreated = false;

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
  const news = await term('category', 'Garland updates', 'garland-updates');
  await ok(await api.post('/api/v1/content/post', {
    data: { title: 'Garland shuttle times', slug: 'garland-shuttle-times', excerpt: 'Two buses.', status: 'published', termIds: [news], contentBlocks: [text('GARLAND-UPDATE-BODY')] },
  }), 'update post');
  await ok(await api.post('/api/v1/content/page', { data: { title: 'Garland test page', slug: 'garland-test-page', status: 'published', contentBlocks: [text('GARLAND-PAGE-BODY')] } }), 'page');

  // The wedding pages; a page that already exists is updated and left in place, except `home`, which is
  // only created when the site has none (and then removed again).
  const pages = (await ok(await api.get('/api/v1/content/page?limit=100'), 'list pages')) as { data: { items: Array<{ id: string; slug: string }> } };
  const upsert = async (slug: string, data: Record<string, unknown>) => {
    const existing = pages.data.items.find((p) => p.slug === slug);
    const res = (await ok(existing ? await api.patch(`/api/v1/content/page/${existing.id}`, { data }) : await api.post('/api/v1/content/page', { data: { ...data, slug } }), `${slug} page`)) as { data?: { post?: { id?: string } } };
    if (!existing && res.data?.post?.id) createdPages.push(res.data.post.id);
  };
  if (!pages.data.items.some((p) => p.slug === 'home')) {
    homeCreated = true;
    await upsert('home', { title: 'Home', excerpt: 'GARLAND-HOME-LINE', status: 'published', contentBlocks: [text('Date: 12 June 2027', 'Venue: The Old Orchard', 'Dress code: Garden formal'), text('GARLAND-HOME-BODY')] });
  }
  await upsert('the-day', {
    title: 'The day', excerpt: 'Two days with you.', status: 'published',
    contentBlocks: [heading('Friday'), text('7 pm Welcome dinner — Lake view'), heading('Saturday'), list('3:30 pm Ceremony — Rose garden', '17:00–19:00 Drinks · Terrace', '7:30 pm Dinner', 'Dancing until late')],
  });
  await upsert('wedding-party', { title: 'Wedding party', status: 'published', contentBlocks: [list('Meera Shah — Maid of honour', 'Dev Patel — Best man')] });
  await upsert('our-story', { title: 'Our story', excerpt: 'GARLAND-STORY-LINE', status: 'published', contentBlocks: [text('We met at a bus stop.')] });
  await upsert('travel', { title: 'Travel', excerpt: 'GARLAND-TRAVEL-LINE', status: 'published', contentBlocks: [text('Fly into Udaipur.')] });
  await upsert('rsvp', { title: 'RSVP', excerpt: 'GARLAND-RSVP-LINE', status: 'published', contentBlocks: [text('Please reply by 1 May.')] });

  cpSync(resolve(import.meta.dirname, '..', '..', '..', '..', 'free-themes', 'garland'), join(dirname(process.env.MAYO_E2E_STATE!), 'themes', 'garland'), { recursive: true });
  const themes = (await ok(await api.get('/api/v1/themes'), 'list themes')) as { data: Array<{ slug: string; type?: string }> | { items: Array<{ slug: string; type?: string }> } };
  const items = Array.isArray(themes.data) ? themes.data : themes.data.items;
  expect(items.find((t) => t.slug === 'garland')?.type).toBe('astro');
  await ok(await api.post('/api/v1/themes/garland/activate', { data: {} }), 'activate garland');
});

test.afterAll(async () => {
  // The pages and terms are Garland's own; take them away so later suites see the usual site.
  for (const id of createdPages) await api?.delete(`/api/v1/content/page/${id}`);
  for (const id of createdTerms) await api?.delete(`/api/v1/taxonomies/terms/${id}`);
  await api?.post('/api/v1/themes/default/activate', { data: {} });
  await api?.dispose();
});

test.use({ storageState: { cookies: [], origins: [] } });

for (const [name, path, status, body] of [
  ['home', '/', 200, 'Garland shuttle times'],
  ['the day', '/the-day', 200, 'Ceremony'],
  ['wedding party', '/wedding-party', 200, 'Meera Shah'],
  ['rsvp', '/rsvp', 200, 'Please reply by 1 May.'],
  ['post', '/post/garland-shuttle-times', 200, 'GARLAND-UPDATE-BODY'],
  ['page', '/garland-test-page', 200, 'GARLAND-PAGE-BODY'],
  ['search', '/search?q=Garland', 200, 'Garland shuttle times'],
  ['404', '/no-such-page-garland', 404, 'This page is not here'],
] as const) {
  test(`Garland ${name} renders`, async ({ page }, testInfo) => {
    const res = await page.goto(path);
    expect(res?.status()).toBe(status);
    await expect(page.locator('main#main')).toContainText(body);
    await expect(page.locator('h1')).toHaveCount(1);
    await expect(page.locator('link[href="/garland/garland.css"]')).toHaveCount(1);
    expect(await page.locator('script:not([src]):not([type="application/ld+json"])').count(), 'inline scripts').toBe(0);
    await expectAccessible(page, testInfo);
  });
}

test('Garland front page shows the wedding, story, day, party, visit cards and updates', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.hero a', { hasText: 'RSVP' })).toHaveAttribute('href', '/rsvp');
  await expect(page.locator('.hero a', { hasText: 'The day' })).toHaveAttribute('href', '/the-day');
  await expect(page.locator('.site-header a.nav-cta')).toHaveAttribute('href', '/rsvp');
  if (homeCreated) {
    await expect(page.locator('.hero-lede')).toHaveText('GARLAND-HOME-LINE');
    await expect(page.locator('.event-facts dt')).toHaveText(['Date', 'Venue', 'Dress code']);
    await expect(page.locator('.event-facts dd').first()).toHaveText('12 June 2027');
    await expect(page.locator('.about')).toContainText('GARLAND-HOME-BODY');
    await expect(page.locator('.about')).not.toContainText('Venue:');
  }
  await expect(page.locator('#story')).toContainText('GARLAND-STORY-LINE');
  await expect(page.locator('#story a', { hasText: 'Read our story' })).toHaveAttribute('href', '/our-story');
  const glance = page.locator('#the-day');
  await expect(glance.locator('.day-title')).toHaveText(['Friday', 'Saturday']);
  await expect(glance.locator('.day').nth(1).locator('.session-title')).toHaveText(['Ceremony', 'Drinks', 'Dinner']);
  await expect(glance.locator('.session-time').nth(2)).toHaveText('17:00–19:00');
  await expect(page.locator('#party .member-name')).toHaveText(['Meera Shah', 'Dev Patel']);
  await expect(page.locator('#party .member-role').first()).toHaveText('Maid of honour');
  await expect(page.locator('#visit .visit-card h3 a')).toHaveText(['Travel']);
  await expect(page.locator('#visit .visit-card')).toContainText('GARLAND-TRAVEL-LINE');
  await expect(page.locator('#updates .tile-title', { hasText: 'Garland shuttle times' })).toHaveCount(1);
  // No mayo-faq plugin on this site: common questions are left out.
  await expect(page.locator('.questions')).toHaveCount(0);
  await expect(page.locator('.rsvp-band')).toContainText('GARLAND-RSVP-LINE');
});

test('Garland day page is a full timeline with an RSVP button', async ({ page }) => {
  await page.goto('/the-day');
  await expect(page.locator('.schedule .day-title')).toHaveText(['Friday', 'Saturday']);
  await expect(page.locator('.schedule .day').nth(1).locator('.session')).toHaveCount(3);
  await expect(page.locator('.session', { hasText: 'Ceremony' }).locator('.session-detail')).toHaveText('Rose garden');
  await expect(page.locator('.article-head a.btn')).toHaveAttribute('href', '/rsvp');
});

test('Garland RSVP page has no RSVP band', async ({ page }) => {
  await page.goto('/rsvp');
  await expect(page.locator('.rsvp-band')).toHaveCount(0);
});

test('Garland dark mode keeps readable colours', async ({ browser }, testInfo) => {
  const context = await browser.newContext({ colorScheme: 'dark' });
  const page = await context.newPage();
  await page.goto(`${process.env.MAYO_E2E_URL}/`);
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgb(18, 22, 19)');
  await expectAccessible(page, testInfo);
  await context.close();
});
