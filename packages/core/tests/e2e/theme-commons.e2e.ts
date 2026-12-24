import { cpSync, existsSync, mkdirSync, symlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test, expect, request, type APIRequestContext } from '@playwright/test';
import { expectAccessible } from './helpers';

// The free Commons membership theme (free-themes/commons) installs into the site's themes folder like an
// upload, builds on activation, and renders home ("Join" to the `join` page and "See the plans", perk
// cards from the `perks` page, "New for members" with the members-only post, plan cards from the
// `membership` page with "Join" links carrying ?plan=, "Free to read" with the public posts), the
// membership page as plans, a members-only post locked with the sign-in box and the plans, a post, a page,
// a category archive, search and 404 with one h1, its own stylesheet, no inline scripts and no serious axe
// violations (light and dark). The "Become a member" band shows on every page except the `join` page.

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
  const cat = (await ok(await api.post('/api/v1/taxonomies/category/terms', { data: { name: 'Commons notes', slug: 'commons-notes' } }), 'category')) as { data: { term: { id: string } } };
  const ids = [cat.data.term.id];
  await ok(await api.post('/api/v1/content/post', {
    data: { title: 'Commons open letter', slug: 'commons-open-letter', excerpt: 'For everyone.', status: 'published', publishedAt: new Date(Date.now() - 60_000).toISOString(), contentBlocks: [text('COMMONS-FREE-BODY')], termIds: ids },
  }), 'public post');
  await ok(await api.post('/api/v1/content/post', {
    data: { title: 'Commons members briefing', slug: 'commons-members-briefing', excerpt: 'The inside story.', status: 'published', visibility: 'members', contentBlocks: [text('COMMONS-SECRET-BODY')], termIds: ids },
  }), 'members post');
  await ok(await api.post('/api/v1/content/page', { data: { title: 'Commons test page', slug: 'commons-test-page', status: 'published', contentBlocks: [text('COMMONS-PAGE-BODY')] } }), 'page');

  // The perks, membership and join pages; a page that already exists is updated and left in place.
  const pages = (await ok(await api.get('/api/v1/content/page?limit=100'), 'list pages')) as { data: { items: Array<{ id: string; slug: string }> } };
  const upsert = async (slug: string, data: Record<string, unknown>) => {
    const existing = pages.data.items.find((p) => p.slug === slug);
    const res = (await ok(existing ? await api.patch(`/api/v1/content/page/${existing.id}`, { data }) : await api.post('/api/v1/content/page', { data: { ...data, slug } }), `${slug} page`)) as { data?: { post?: { id?: string } } };
    // Only a page this suite created is removed again afterwards.
    if (!existing && res.data?.post?.id) created.push(res.data.post.id);
  };
  await upsert('perks', {
    title: 'What members get',
    excerpt: 'COMMONS-PERKS-LINE',
    status: 'published',
    contentBlocks: [heading('Monthly calls'), text('Live with the team.'), heading('The archive'), text('Every past issue.')],
  });
  await upsert('membership', {
    title: 'Membership',
    excerpt: 'COMMONS-MEMBERSHIP-LINE',
    status: 'published',
    contentBlocks: [heading('Reader'), text('Free'), text('The free posts.'), list('Weekly letter'), heading('Member (popular)'), text('$5 / month'), list('Every members-only post', 'Monthly calls')],
  });
  await upsert('join', { title: 'Join', excerpt: 'COMMONS-JOIN-LINE', status: 'published', contentBlocks: [text('Pick a plan and write to us.')] });

  cpSync(resolve(import.meta.dirname, '..', '..', '..', '..', 'free-themes', 'commons'), join(dirname(process.env.MAYO_E2E_STATE!), 'themes', 'commons'), { recursive: true });
  const themes = (await ok(await api.get('/api/v1/themes'), 'list themes')) as { data: Array<{ slug: string; type?: string }> | { items: Array<{ slug: string; type?: string }> } };
  const items = Array.isArray(themes.data) ? themes.data : themes.data.items;
  expect(items.find((t) => t.slug === 'commons')?.type).toBe('astro');
  await ok(await api.post('/api/v1/themes/commons/activate', { data: {} }), 'activate commons');
});

test.afterAll(async () => {
  // The perks, membership and join pages are Commons's own; take them away so later suites see the usual pages.
  for (const id of created) await api?.delete(`/api/v1/content/page/${id}`);
  await api?.post('/api/v1/themes/default/activate', { data: {} });
  await api?.dispose();
});

test.use({ storageState: { cookies: [], origins: [] } });

for (const [name, path, status, body] of [
  ['home', '/', 200, 'Commons open letter'],
  ['membership', '/membership', 200, 'Every members-only post'],
  ['members post', '/post/commons-members-briefing', 200, 'This post is for members'],
  ['post', '/post/commons-open-letter', 200, 'COMMONS-FREE-BODY'],
  ['page', '/commons-test-page', 200, 'COMMONS-PAGE-BODY'],
  ['category', '/category/commons-notes', 200, 'Commons open letter'],
  ['search', '/search?q=Commons', 200, 'Commons open letter'],
  ['404', '/no-such-page-commons', 404, 'This page is not here'],
] as const) {
  test(`Commons ${name} renders`, async ({ page }, testInfo) => {
    const res = await page.goto(path);
    expect(res?.status()).toBe(status);
    await expect(page.locator('main#main')).toContainText(body);
    await expect(page.locator('h1')).toHaveCount(1);
    await expect(page.locator('link[href="/commons/commons.css"]')).toHaveCount(1);
    expect(await page.locator('script:not([src]):not([type="application/ld+json"])').count(), 'inline scripts').toBe(0);
    await expectAccessible(page, testInfo);
  });
}

test('Commons front page shows join and sign in, perks, members-only and free posts, plans', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.hero a', { hasText: 'Join' })).toHaveAttribute('href', '/join');
  await expect(page.locator('.hero a', { hasText: 'See the plans' })).toHaveAttribute('href', '/membership');
  await expect(page.locator('.site-header a.nav-cta')).toHaveAttribute('href', '/join');
  await expect(page.locator('.site-header a', { hasText: 'Sign in' })).toHaveAttribute('href', '/login?next=%2F');
  await expect(page.locator('.perks h2')).toHaveText('What members get');
  await expect(page.locator('.perks .section-lede')).toHaveText('COMMONS-PERKS-LINE');
  await expect(page.locator('.perks .perk-title')).toHaveText(['Monthly calls', 'The archive']);
  const locked = page.locator('.members-only .tile', { has: page.locator('.tile-title', { hasText: 'Commons members briefing' }) });
  await expect(locked.locator('.badge')).toHaveText('Members');
  await expect(locked.locator('.tile-excerpt')).toHaveText('The inside story.');
  await expect(page.locator('.news .tile-title', { hasText: 'Commons members briefing' })).toHaveCount(0);
  await expect(page.locator('.news .tile-title', { hasText: 'Commons open letter' })).toHaveCount(1);
  await expect(page.locator('.pricing .plan-name')).toHaveText(['Reader', 'Member']);
  await expect(page.locator('.pricing .plan-featured .plan-badge')).toHaveText('Most popular');
  await expect(page.locator('.pricing .plan-featured a')).toHaveAttribute('href', '/join?plan=member');
  await expect(page.locator('.pricing .plan a').first()).toHaveAttribute('href', '/join?plan=reader');
  // No mayo-faq plugin on this site: quotes and questions are left out.
  await expect(page.locator('.quotes')).toHaveCount(0);
  await expect(page.locator('.questions')).toHaveCount(0);
  await expect(page.locator('.join-band')).toContainText('COMMONS-JOIN-LINE');
});

test('Commons membership page shows the plans with a join button each', async ({ page }) => {
  await page.goto('/membership');
  await expect(page.locator('main h1')).toHaveText('Membership');
  await expect(page.locator('.membership-page .lede')).toHaveText('COMMONS-MEMBERSHIP-LINE');
  await expect(page.locator('.membership-page h2.plan-name')).toHaveText(['Reader', 'Member']);
  await expect(page.locator('.membership-page .plan a', { hasText: 'Join' })).toHaveCount(2);
});

test('Commons locks a members-only post with sign in and the plans', async ({ page }) => {
  await page.goto('/post/commons-members-briefing');
  await expect(page.locator('main')).not.toContainText('COMMONS-SECRET-BODY');
  await expect(page.locator('.members-gate .members-lock a', { hasText: 'Sign in to read' })).toHaveAttribute('href', '/login?next=%2Fpost%2Fcommons-members-briefing');
  await expect(page.locator('.members-gate .gate-plans h2')).toHaveText('Become a member');
  await expect(page.locator('.members-gate .plan-name')).toHaveText(['Reader', 'Member']);
  await expect(page.locator('.members-gate .plan-featured a')).toHaveAttribute('href', '/join?plan=member');
});

test('Commons shows the join band everywhere except on the join page', async ({ page }) => {
  await page.goto('/post/commons-open-letter');
  await expect(page.locator('.join-band a', { hasText: 'Join' })).toHaveAttribute('href', '/join');
  await page.goto('/join');
  await expect(page.locator('.join-band')).toHaveCount(0);
  await expect(page.locator('.site-header a.nav-cta')).toHaveAttribute('aria-current', 'page');
});

test('Commons dark mode keeps readable colours', async ({ browser }, testInfo) => {
  const context = await browser.newContext({ colorScheme: 'dark' });
  const page = await context.newPage();
  await page.goto(`${process.env.MAYO_E2E_URL}/`);
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgb(12, 13, 29)');
  await expectAccessible(page, testInfo);
  await context.close();
});
