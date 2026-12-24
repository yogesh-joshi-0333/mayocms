import { cpSync, existsSync, mkdirSync, symlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test, expect, request, type APIRequestContext } from '@playwright/test';
import { expectAccessible } from './helpers';
import { tinyMp3 } from '../helpers/audio-fixtures';

// The free Cadence podcast theme (free-themes/cadence) installs into the site's themes folder like an upload,
// builds on activation, and renders home (the latest episode with a player, "Listen on" links from the
// `subscribe` page, the earlier episodes), an episode page with the player, number, season and show
// notes, a page, search and 404 with one h1, its own stylesheet, no inline scripts and no serious axe
// violations (light and dark). Audio comes from a real MP3 upload.

let api: APIRequestContext;

async function ok(res: Awaited<ReturnType<APIRequestContext['post']>>, what: string) {
  if (!res.ok()) throw new Error(`${what}: ${res.status()} ${await res.text()}`);
  return res.json();
}

const text = (...lines: string[]) => ({ type: 'paragraph', content: lines.flatMap((l, i) => (i > 0 ? [{ type: 'hardBreak' }, { type: 'text', text: l }] : [{ type: 'text', text: l }])) });

const link = (t: string, href: string) => ({ type: 'paragraph', content: [{ type: 'text', text: t, marks: [{ type: 'link', attrs: { href } }] }] });

const createdPages: string[] = [];

test.describe.configure({ mode: 'serial' });

const createdMedia: string[] = [];
let audioUrl = '';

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
  const up = (await ok(await api.post('/api/v1/media/upload', { multipart: { file: { name: 'cadence-ep.mp3', mimeType: 'audio/mpeg', buffer: tinyMp3({ frames: 4 }) } } }), 'upload mp3')) as { data: { id: string; url: string } };
  createdMedia.push(up.data.id);
  audioUrl = up.data.url;
  await ok(await api.post('/api/v1/content/post', {
    data: {
      title: 'Cadence episode one', slug: 'cadence-episode-one', excerpt: 'The first one.', status: 'published',
      contentBlocks: [text('Episode: 1'), text('Season: 2'), text('Duration: 31 min'), link('Listen to the episode', audioUrl), text('CADENCE-SHOW-NOTES')],
    },
  }), 'episode post');
  await ok(await api.post('/api/v1/content/post', {
    data: { title: 'Cadence trailer', slug: 'cadence-trailer', status: 'published', contentBlocks: [text('CADENCE-TRAILER-BODY'), link('Evil audio', 'https://evil.example/x.mp3')] },
  }), 'trailer post');
  await ok(await api.post('/api/v1/content/page', { data: { title: 'Cadence test page', slug: 'cadence-test-page', status: 'published', contentBlocks: [text('CADENCE-PAGE-BODY')] } }), 'page');
  const pages = (await ok(await api.get('/api/v1/content/page?limit=100'), 'list pages')) as { data: { items: Array<{ id: string; slug: string }> } };
  const existing = pages.data.items.find((p) => p.slug === 'subscribe');
  const data = { title: 'Subscribe', status: 'published', contentBlocks: [link('Apple Podcasts', 'https://podcasts.apple.com/example'), link('Not shown', 'javascript:alert(1)')] };
  const res = (await ok(existing ? await api.patch(`/api/v1/content/page/${existing.id}`, { data }) : await api.post('/api/v1/content/page', { data: { ...data, slug: 'subscribe' } }), 'subscribe page')) as { data?: { post?: { id?: string } } };
  if (!existing && res.data?.post?.id) createdPages.push(res.data.post.id);

  cpSync(resolve(import.meta.dirname, '..', '..', '..', '..', 'free-themes', 'cadence'), join(dirname(process.env.MAYO_E2E_STATE!), 'themes', 'cadence'), { recursive: true });
  const themes = (await ok(await api.get('/api/v1/themes'), 'list themes')) as { data: Array<{ slug: string; type?: string }> | { items: Array<{ slug: string; type?: string }> } };
  const items = Array.isArray(themes.data) ? themes.data : themes.data.items;
  expect(items.find((t) => t.slug === 'cadence')?.type).toBe('astro');
  await ok(await api.post('/api/v1/themes/cadence/activate', { data: {} }), 'activate cadence');
});

test.afterAll(async () => {
  for (const id of createdPages) await api?.delete(`/api/v1/content/page/${id}`);
  for (const id of createdMedia) await api?.delete(`/api/v1/media/${id}`);
  await api?.post('/api/v1/themes/default/activate', { data: {} });
  await api?.dispose();
});

test.use({ storageState: { cookies: [], origins: [] } });

for (const [name, path, status, bodyText] of [
  ['home', '/', 200, 'Cadence episode one'],
  ['episode', '/post/cadence-episode-one', 200, 'CADENCE-SHOW-NOTES'],
  ['page', '/cadence-test-page', 200, 'CADENCE-PAGE-BODY'],
  ['search', '/search?q=Cadence', 200, 'Cadence episode one'],
  ['404', '/no-such-page-cadence', 404, 'This page is not here'],
] as const) {
  test(`Cadence ${name} renders`, async ({ page }, testInfo) => {
    const res = await page.goto(path);
    expect(res?.status()).toBe(status);
    await expect(page.locator('main#main')).toContainText(bodyText);
    await expect(page.locator('h1')).toHaveCount(1);
    await expect(page.locator('link[href="/cadence/cadence.css"]')).toHaveCount(1);
    expect(await page.locator('script:not([src]):not([type="application/ld+json"])').count(), 'inline scripts').toBe(0);
    await expectAccessible(page, testInfo);
  });
}

test('Cadence front page puts the latest episode with its player first, and the listen links', async ({ page }) => {
  await page.goto('/');
  const latest = page.locator('section.latest');
  await expect(latest.locator('.latest-title')).toContainText('Cadence episode one');
  await expect(latest.locator('.entry-meta')).toContainText('Episode 1');
  await expect(latest.locator('.entry-meta')).toContainText('Season 2');
  await expect(latest.locator('.entry-meta')).toContainText('31 min');
  await expect(latest.locator('audio source')).toHaveAttribute('src', audioUrl);
  const listen = page.locator('.hero .listen a');
  await expect(listen).toHaveCount(1);
  await expect(listen).toHaveAttribute('href', 'https://podcasts.apple.com/example');
});

test('Cadence episode page has the player and no audio from other sites', async ({ page }) => {
  await page.goto('/post/cadence-episode-one');
  await expect(page.locator('.player audio')).toHaveCount(1);
  await expect(page.locator('.player audio')).toHaveAttribute('aria-label', 'Play: Cadence episode one');
  await expect(page.locator('.prose')).not.toContainText('Episode: 1');
  await page.goto('/post/cadence-trailer');
  await expect(page.locator('audio')).toHaveCount(0);
});

test('Cadence audio is served by the site and the CSP lets it play', async ({ page }) => {
  const res = await page.goto('/post/cadence-episode-one');
  expect(res?.headers()['content-security-policy']).toMatch(/media-src 'self'/);
  const audio = await page.request.get(audioUrl);
  expect(audio.status()).toBe(200);
  expect(audio.headers()['content-type']).toBe('audio/mpeg');
  expect(audio.headers()['x-content-type-options']).toBe('nosniff');
});

test('Cadence dark mode keeps readable colours', async ({ browser }, testInfo) => {
  const context = await browser.newContext({ colorScheme: 'dark' });
  const page = await context.newPage();
  await page.goto(`${process.env.MAYO_E2E_URL}/`);
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgb(22, 18, 17)');
  await expectAccessible(page, testInfo);
  await context.close();
});
