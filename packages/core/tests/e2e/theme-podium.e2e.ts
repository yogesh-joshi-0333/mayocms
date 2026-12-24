import { cpSync, existsSync, mkdirSync, symlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test, expect, request, type APIRequestContext } from '@playwright/test';
import { expectAccessible } from './helpers';

// The free Podium event theme (free-themes/podium) installs into the site's themes folder like an upload,
// builds on activation, and renders home (event facts from the `home` page, "Get tickets" and "See the
// schedule", schedule at a glance, speakers, ticket cards with sold-out and popular marks and links to the
// ticket shop, sponsors by tier, news), the schedule page as a timetable, the speakers page, the tickets
// page, the ticket band (not on the tickets page), a post, a page, search and 404 with one h1, its own
// stylesheet, no inline scripts and no serious axe violations (light and dark).

let api: APIRequestContext;

async function ok(res: Awaited<ReturnType<APIRequestContext['post']>>, what: string) {
  if (!res.ok()) throw new Error(`${what}: ${res.status()} ${await res.text()}`);
  return res.json();
}

const text = (...lines: string[]) => ({ type: 'paragraph', content: lines.flatMap((l, i) => (i > 0 ? [{ type: 'hardBreak' }, { type: 'text', text: l }] : [{ type: 'text', text: l }])) });
const heading = (t: string) => ({ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: t }] });
const list = (...items: string[]) => ({ type: 'bulletList', content: items.map((i) => ({ type: 'listItem', content: [text(i)] })) });
const button = (url: string, label: string) => ({ type: 'button', attrs: { url, label, style: 'primary' } });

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
  const news = await term('category', 'Podium news', 'podium-news');
  await ok(await api.post('/api/v1/content/post', {
    data: { title: 'Podium line-up announced', slug: 'podium-line-up-announced', excerpt: 'Twelve talks.', status: 'published', termIds: [news], contentBlocks: [text('PODIUM-NEWS-BODY')] },
  }), 'news post');
  await ok(await api.post('/api/v1/content/page', { data: { title: 'Podium test page', slug: 'podium-test-page', status: 'published', contentBlocks: [text('PODIUM-PAGE-BODY')] } }), 'page');

  // The event pages; a page that already exists is updated and left in place, except `home`, which is
  // only created when the site has none (and then removed again).
  const pages = (await ok(await api.get('/api/v1/content/page?limit=100'), 'list pages')) as { data: { items: Array<{ id: string; slug: string }> } };
  const upsert = async (slug: string, data: Record<string, unknown>) => {
    const existing = pages.data.items.find((p) => p.slug === slug);
    const res = (await ok(existing ? await api.patch(`/api/v1/content/page/${existing.id}`, { data }) : await api.post('/api/v1/content/page', { data: { ...data, slug } }), `${slug} page`)) as { data?: { post?: { id?: string } } };
    if (!existing && res.data?.post?.id) createdPages.push(res.data.post.id);
  };
  if (!pages.data.items.some((p) => p.slug === 'home')) {
    homeCreated = true;
    await upsert('home', { title: 'Home', excerpt: 'PODIUM-HOME-LINE', status: 'published', contentBlocks: [text('Date: 13–14 May 2027', 'Venue: Riverside Hall', 'City: Pune'), text('PODIUM-HOME-BODY')] });
  }
  await upsert('schedule', {
    title: 'Schedule', excerpt: 'Two days, one hall.', status: 'published',
    contentBlocks: [heading('Day 1'), text('09:00 Doors open', '09:30 — Opening keynote — Asha Rao · Main hall'), list('11:00–11:45 Building for everyone', '12:00 Lunch', '13:00 Panel'), heading('Day 2'), text('10:00 Workshops · Room B')],
  });
  await upsert('speakers', { title: 'Speakers', status: 'published', contentBlocks: [list('Asha Rao — Head of Design, Northwind', 'Ben Ito — Engineer')] });
  await upsert('tickets', {
    title: 'Tickets', excerpt: 'PODIUM-TICKETS-LINE', status: 'published',
    contentBlocks: [button('/shop/podium', 'Buy tickets'), heading('Early bird (sold out)'), text('$99'), heading('Standard (popular)'), text('$149 / person', 'Both days'), list('All talks', 'Lunch'), heading('Online'), text('Free')],
  });
  await upsert('sponsors', { title: 'Sponsors', status: 'published', contentBlocks: [heading('Gold'), list('Northwind', 'Globex'), heading('Partners'), list('Initech')] });

  cpSync(resolve(import.meta.dirname, '..', '..', '..', '..', 'free-themes', 'podium'), join(dirname(process.env.MAYO_E2E_STATE!), 'themes', 'podium'), { recursive: true });
  const themes = (await ok(await api.get('/api/v1/themes'), 'list themes')) as { data: Array<{ slug: string; type?: string }> | { items: Array<{ slug: string; type?: string }> } };
  const items = Array.isArray(themes.data) ? themes.data : themes.data.items;
  expect(items.find((t) => t.slug === 'podium')?.type).toBe('astro');
  await ok(await api.post('/api/v1/themes/podium/activate', { data: {} }), 'activate podium');
});

test.afterAll(async () => {
  // The pages and terms are Podium's own; take them away so later suites see the usual site.
  for (const id of createdPages) await api?.delete(`/api/v1/content/page/${id}`);
  for (const id of createdTerms) await api?.delete(`/api/v1/taxonomies/terms/${id}`);
  await api?.post('/api/v1/themes/default/activate', { data: {} });
  await api?.dispose();
});

test.use({ storageState: { cookies: [], origins: [] } });

for (const [name, path, status, body] of [
  ['home', '/', 200, 'Podium line-up announced'],
  ['schedule', '/schedule', 200, 'Opening keynote'],
  ['speakers', '/speakers', 200, 'Asha Rao'],
  ['tickets', '/tickets', 200, 'Standard'],
  ['post', '/post/podium-line-up-announced', 200, 'PODIUM-NEWS-BODY'],
  ['page', '/podium-test-page', 200, 'PODIUM-PAGE-BODY'],
  ['search', '/search?q=Podium', 200, 'Podium line-up announced'],
  ['404', '/no-such-page-podium', 404, 'This page is not here'],
] as const) {
  test(`Podium ${name} renders`, async ({ page }, testInfo) => {
    const res = await page.goto(path);
    expect(res?.status()).toBe(status);
    await expect(page.locator('main#main')).toContainText(body);
    await expect(page.locator('h1')).toHaveCount(1);
    await expect(page.locator('link[href="/podium/podium.css"]')).toHaveCount(1);
    expect(await page.locator('script:not([src]):not([type="application/ld+json"])').count(), 'inline scripts').toBe(0);
    await expectAccessible(page, testInfo);
  });
}

test('Podium front page shows the event, schedule, speakers, tickets, sponsors and news', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.hero a', { hasText: 'Get tickets' })).toHaveAttribute('href', '/tickets');
  await expect(page.locator('.hero a', { hasText: 'See the schedule' })).toHaveAttribute('href', '/schedule');
  await expect(page.locator('.site-header a.nav-cta')).toHaveAttribute('href', '/tickets');
  if (homeCreated) {
    await expect(page.locator('.hero-lede')).toHaveText('PODIUM-HOME-LINE');
    await expect(page.locator('.event-facts dt')).toHaveText(['Date', 'Venue', 'City']);
    await expect(page.locator('.event-facts dd').first()).toHaveText('13–14 May 2027');
    await expect(page.locator('.about')).toContainText('PODIUM-HOME-BODY');
    await expect(page.locator('.about')).not.toContainText('Venue:');
  }
  // At a glance: the first four sessions of each of the first two days.
  const glance = page.locator('#schedule');
  await expect(glance.locator('.day-title')).toHaveText(['Day 1', 'Day 2']);
  await expect(glance.locator('.day').first().locator('.session-title')).toHaveText(['Doors open', 'Opening keynote', 'Building for everyone', 'Lunch']);
  await expect(glance.locator('.session-time').nth(2)).toHaveText('11:00–11:45');
  await expect(page.locator('#speakers .speaker-name')).toHaveText(['Asha Rao', 'Ben Ito']);
  await expect(page.locator('#speakers .speaker-role').first()).toHaveText('Head of Design, Northwind');
  const tickets = page.locator('#tickets .plan');
  await expect(tickets.locator('.plan-name')).toHaveText(['Early bird', 'Standard', 'Online']);
  await expect(tickets.nth(0).locator('.plan-badge')).toHaveText('Sold out');
  await expect(tickets.nth(0).locator('a.btn')).toHaveCount(0);
  await expect(tickets.nth(1).locator('.plan-badge')).toHaveText('Most popular');
  await expect(tickets.nth(1).locator('a.btn')).toHaveAttribute('href', '/shop/podium?ticket=standard');
  await expect(page.locator('#sponsors .sponsor-tier')).toHaveText(['Gold', 'Partners']);
  await expect(page.locator('#sponsors .sponsor-list li')).toHaveText(['Northwind', 'Globex', 'Initech']);
  await expect(page.locator('#news .tile-title', { hasText: 'Podium line-up announced' })).toHaveCount(1);
  // No mayo-faq or mayo-events plugin on this site: those parts are left out.
  await expect(page.locator('.questions')).toHaveCount(0);
  await expect(page.locator('.events')).toHaveCount(0);
  await expect(page.locator('.ticket-band')).toContainText('PODIUM-TICKETS-LINE');
});

test('Podium schedule page is a full timetable', async ({ page }) => {
  await page.goto('/schedule');
  await expect(page.locator('.schedule .day-title')).toHaveText(['Day 1', 'Day 2']);
  await expect(page.locator('.schedule .day').first().locator('.session')).toHaveCount(5);
  await expect(page.locator('.session', { hasText: 'Opening keynote' }).locator('.session-detail')).toHaveText('Asha Rao · Main hall');
  await expect(page.locator('.session', { hasText: 'Workshops' }).locator('.session-detail')).toHaveText('Room B');
  await expect(page.locator('.article-head a.btn')).toHaveAttribute('href', '/tickets');
});

test('Podium tickets page shows the cards and no ticket band', async ({ page }) => {
  await page.goto('/tickets');
  await expect(page.locator('.tickets-page .plan')).toHaveCount(3);
  await expect(page.locator('.tickets-page .plan', { hasText: 'Online' }).locator('a.btn')).toHaveAttribute('href', '/shop/podium?ticket=online');
  await expect(page.locator('.ticket-band')).toHaveCount(0);
});

test('Podium dark mode keeps readable colours', async ({ browser }, testInfo) => {
  const context = await browser.newContext({ colorScheme: 'dark' });
  const page = await context.newPage();
  await page.goto(`${process.env.MAYO_E2E_URL}/`);
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgb(18, 10, 23)');
  await expectAccessible(page, testInfo);
  await context.close();
});
