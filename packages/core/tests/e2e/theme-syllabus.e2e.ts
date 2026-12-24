import { cpSync, existsSync, mkdirSync, symlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test, expect, request, type APIRequestContext } from '@playwright/test';
import { expectAccessible } from './helpers';

// The free Syllabus course site theme (free-themes/syllabus) installs into the site's themes folder like
// an upload, builds on activation, and renders home ("Browse courses" to the course category, "Meet your
// teacher", course cards with facts and prices, blog posts without the courses), the course category, a
// course (facts, price, sale, enrol button from its button block, the outline linking to anchored
// headings; the enrol page fallback), a blog post, a page, search and 404 with one h1, its own stylesheet,
// no inline scripts and no serious axe violations (light and dark).

let api: APIRequestContext;

async function ok(res: Awaited<ReturnType<APIRequestContext['post']>>, what: string) {
  if (!res.ok()) throw new Error(`${what}: ${res.status()} ${await res.text()}`);
  return res.json();
}

const text = (...lines: string[]) => ({ type: 'paragraph', content: lines.flatMap((l, i) => (i > 0 ? [{ type: 'hardBreak' }, { type: 'text', text: l }] : [{ type: 'text', text: l }])) });
const heading = (t: string, level = 2) => ({ type: 'heading', attrs: { level }, content: [{ type: 'text', text: t }] });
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
  const courses = await term('category', 'Courses', 'courses');
  const blog = await term('category', 'Syllabus blog', 'syllabus-blog');
  const older = new Date(Date.now() - 120_000).toISOString();
  await ok(await api.post('/api/v1/content/post', {
    data: { title: 'Syllabus bread basics', slug: 'syllabus-bread-basics', excerpt: 'Bake real bread at home.', status: 'published', publishedAt: older, termIds: [courses],
      contentBlocks: [
        text('Level: Beginner', 'Duration: 6 weeks', 'Price: $49 (was $79)'),
        button('/pay/syllabus-bread', 'Join the class'),
        text('SYLLABUS-BREAD-BODY'),
        heading('Getting started'),
        list('Tools you need', 'Your first loaf'),
        heading('Shaping and baking'),
        heading('Folding', 3),
        heading('Scoring', 3),
      ] },
  }), 'bread course');
  await ok(await api.post('/api/v1/content/post', {
    data: { title: 'Syllabus pastry class', slug: 'syllabus-pastry-class', excerpt: 'Flaky every time.', status: 'published', termIds: [courses],
      contentBlocks: [text('Level: Intermediate'), text('Price: Free'), text('SYLLABUS-PASTRY-BODY')] },
  }), 'pastry course');
  await ok(await api.post('/api/v1/content/post', {
    data: { title: 'Syllabus kitchen news', slug: 'syllabus-kitchen-news', excerpt: 'New dates.', status: 'published', termIds: [blog], contentBlocks: [text('SYLLABUS-NEWS-BODY')] },
  }), 'blog post');
  await ok(await api.post('/api/v1/content/page', { data: { title: 'Syllabus test page', slug: 'syllabus-test-page', status: 'published', contentBlocks: [text('SYLLABUS-PAGE-BODY')] } }), 'page');

  // The about and enrol pages; a page that already exists is updated and left in place.
  const pages = (await ok(await api.get('/api/v1/content/page?limit=100'), 'list pages')) as { data: { items: Array<{ id: string; slug: string }> } };
  const upsert = async (slug: string, data: Record<string, unknown>) => {
    const existing = pages.data.items.find((p) => p.slug === slug);
    const res = (await ok(existing ? await api.patch(`/api/v1/content/page/${existing.id}`, { data }) : await api.post('/api/v1/content/page', { data: { ...data, slug } }), `${slug} page`)) as { data?: { post?: { id?: string } } };
    if (!existing && res.data?.post?.id) createdPages.push(res.data.post.id);
  };
  await upsert('about', { title: 'About the teacher', status: 'published', contentBlocks: [text('SYLLABUS-ABOUT-BODY')] });
  await upsert('enrol', { title: 'Enrol', status: 'published', contentBlocks: [text('Tell us which course you would like.')] });

  cpSync(resolve(import.meta.dirname, '..', '..', '..', '..', 'free-themes', 'syllabus'), join(dirname(process.env.MAYO_E2E_STATE!), 'themes', 'syllabus'), { recursive: true });
  const themes = (await ok(await api.get('/api/v1/themes'), 'list themes')) as { data: Array<{ slug: string; type?: string }> | { items: Array<{ slug: string; type?: string }> } };
  const items = Array.isArray(themes.data) ? themes.data : themes.data.items;
  expect(items.find((t) => t.slug === 'syllabus')?.type).toBe('astro');
  await ok(await api.post('/api/v1/themes/syllabus/activate', { data: {} }), 'activate syllabus');
});

test.afterAll(async () => {
  // The pages and terms are Syllabus's own; take them away so later suites see the usual site.
  for (const id of createdPages) await api?.delete(`/api/v1/content/page/${id}`);
  for (const id of createdTerms) await api?.delete(`/api/v1/taxonomies/terms/${id}`);
  await api?.post('/api/v1/themes/default/activate', { data: {} });
  await api?.dispose();
});

test.use({ storageState: { cookies: [], origins: [] } });

for (const [name, path, status, body] of [
  ['home', '/', 200, 'Syllabus pastry class'],
  ['courses', '/category/courses', 200, 'Syllabus bread basics'],
  ['course', '/post/syllabus-bread-basics', 200, 'SYLLABUS-BREAD-BODY'],
  ['post', '/post/syllabus-kitchen-news', 200, 'SYLLABUS-NEWS-BODY'],
  ['page', '/syllabus-test-page', 200, 'SYLLABUS-PAGE-BODY'],
  ['search', '/search?q=Syllabus', 200, 'Syllabus kitchen news'],
  ['404', '/no-such-page-syllabus', 404, 'This page is not here'],
] as const) {
  test(`Syllabus ${name} renders`, async ({ page }, testInfo) => {
    const res = await page.goto(path);
    expect(res?.status()).toBe(status);
    await expect(page.locator('main#main')).toContainText(body);
    await expect(page.locator('h1')).toHaveCount(1);
    await expect(page.locator('link[href="/syllabus/syllabus.css"]')).toHaveCount(1);
    expect(await page.locator('script:not([src]):not([type="application/ld+json"])').count(), 'inline scripts').toBe(0);
    await expectAccessible(page, testInfo);
  });
}

test('Syllabus front page shows the course buttons, course cards and blog posts', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.hero a', { hasText: 'Browse courses' })).toHaveAttribute('href', '/category/courses');
  await expect(page.locator('.hero a', { hasText: 'Meet your teacher' })).toHaveAttribute('href', '/about');
  const list = page.locator('#courses');
  await expect(list.locator('.tile-title').first()).toHaveText('Syllabus pastry class');
  const bread = list.locator('.tile', { has: page.locator('.tile-title', { hasText: 'Syllabus bread basics' }) });
  await expect(bread.locator('.tile-meta')).toContainText('Beginner');
  await expect(bread.locator('.tile-meta')).toContainText('6 weeks');
  await expect(bread.locator('.tile-meta')).toContainText('4 lessons');
  await expect(bread.locator('.course-price')).toContainText('$49');
  await expect(bread.locator('.course-price s')).toContainText('$79');
  // Courses stay out of the blog.
  await expect(page.locator('#blog .tile-title', { hasText: 'Syllabus kitchen news' })).toHaveCount(1);
  await expect(page.locator('#blog .tile-title', { hasText: 'Syllabus pastry class' })).toHaveCount(0);
  // No mayo-faq plugin on this site: quotes and questions are left out.
  await expect(page.locator('.quotes')).toHaveCount(0);
  await expect(page.locator('.questions')).toHaveCount(0);
});

test('Syllabus course page shows the facts, the enrol button and the outline once', async ({ page }) => {
  await page.goto('/post/syllabus-bread-basics');
  const box = page.locator('.course-box');
  await expect(box.locator('.course-facts dt')).toHaveText(['Level', 'Duration', 'Lessons']);
  await expect(box.locator('.course-facts dd')).toHaveText(['Beginner', '6 weeks', '4']);
  await expect(box.locator('.course-price strong')).toHaveText('$49');
  await expect(box.locator('.course-price s')).toContainText('$79');
  const enrol = box.locator('a.btn');
  await expect(enrol).toHaveAttribute('href', '/pay/syllabus-bread');
  await expect(enrol).toContainText('Join the class');
  // The outline links to the anchored module headings.
  await expect(page.locator('.outline .module-title')).toHaveText(['1Getting started', '2Shaping and baking']);
  await expect(page.locator('.outline .module-title').first()).toHaveAttribute('href', '#getting-started');
  await expect(page.locator('.prose h2#getting-started')).toHaveCount(1);
  await expect(page.locator('.outline .lessons li')).toHaveText(['Tools you need', 'Your first loaf', 'Folding', 'Scoring']);
  // The fact lines and the button are not repeated in the text.
  await expect(page.locator('.prose')).toContainText('SYLLABUS-BREAD-BODY');
  await expect(page.locator('.prose')).not.toContainText('Duration: 6 weeks');
  await expect(page.locator('.prose a', { hasText: 'Join the class' })).toHaveCount(0);
  await expect(page.locator('aside.more h2')).toHaveText('More courses');
});

test('Syllabus course without a button enrols through the enrol page', async ({ page }) => {
  await page.goto('/post/syllabus-pastry-class');
  await expect(page.locator('.course-box .course-price strong')).toHaveText('Free');
  await expect(page.locator('.course-box a.btn', { hasText: 'Enrol' })).toHaveAttribute('href', '/enrol?course=syllabus-pastry-class');
  await expect(page.locator('.outline')).toHaveCount(0);
});

test('Syllabus dark mode keeps readable colours', async ({ browser }, testInfo) => {
  const context = await browser.newContext({ colorScheme: 'dark' });
  const page = await context.newPage();
  await page.goto(`${process.env.MAYO_E2E_URL}/post/syllabus-bread-basics`);
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgb(11, 17, 32)');
  await expectAccessible(page, testInfo);
  await context.close();
});
