import { cpSync, existsSync, mkdirSync, symlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test, expect, request, type APIRequestContext } from '@playwright/test';
import { expectAccessible } from './helpers';

// The free Vita resume theme (free-themes/vita) installs into the site's themes folder like an upload,
// builds on activation, and renders home (name, role, contact links from the `contact` page, the print
// button, experience, education and skills at a glance, the latest posts as selected work), the
// experience and skills pages in full, a post, a page, search and 404 with one h1, its own stylesheet,
// no inline scripts and no serious axe violations (light and dark).

let api: APIRequestContext;

async function ok(res: Awaited<ReturnType<APIRequestContext['post']>>, what: string) {
  if (!res.ok()) throw new Error(`${what}: ${res.status()} ${await res.text()}`);
  return res.json();
}

const text = (...lines: string[]) => ({ type: 'paragraph', content: lines.flatMap((l, i) => (i > 0 ? [{ type: 'hardBreak' }, { type: 'text', text: l }] : [{ type: 'text', text: l }])) });
const heading = (t: string) => ({ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: t }] });
const list = (...items: string[]) => ({ type: 'bulletList', content: items.map((i) => ({ type: 'listItem', content: [text(i)] })) });

const link = (t: string, href: string) => ({ type: 'paragraph', content: [{ type: 'text', text: t, marks: [{ type: 'link', attrs: { href } }] }] });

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
  const work = await term('category', 'Vita work', 'vita-work');
  await ok(await api.post('/api/v1/content/post', {
    data: { title: 'Vita booking app case study', slug: 'vita-booking-app', excerpt: 'How we cut booking time.', status: 'published', termIds: [work], contentBlocks: [text('VITA-POST-BODY')] },
  }), 'work post');
  await ok(await api.post('/api/v1/content/page', { data: { title: 'Vita test page', slug: 'vita-test-page', status: 'published', contentBlocks: [text('VITA-PAGE-BODY')] } }), 'page');

  // The resume pages; a page that already exists is updated and left in place.
  const pages = (await ok(await api.get('/api/v1/content/page?limit=100'), 'list pages')) as { data: { items: Array<{ id: string; slug: string }> } };
  const upsert = async (slug: string, data: Record<string, unknown>) => {
    const existing = pages.data.items.find((p) => p.slug === slug);
    const res = (await ok(existing ? await api.patch(`/api/v1/content/page/${existing.id}`, { data }) : await api.post('/api/v1/content/page', { data: { ...data, slug } }), `${slug} page`)) as { data?: { post?: { id?: string } } };
    if (!existing && res.data?.post?.id) createdPages.push(res.data.post.id);
  };
  await upsert('experience', {
    title: 'Experience', excerpt: 'Ten years of product design.', status: 'published',
    contentBlocks: [
      heading('Lead Designer — Northwind'), text('2021 – now · Remote'), text('Lead the design of the booking app.'), list('Built the design system', 'Hired 4 designers'),
      heading('Designer at Contoso'), text('2018 – 2021'), text('Redesigned checkout.'),
      heading('Junior Designer — Fabrikam'), text('2016 – 2018'),
      heading('Intern — Tailspin'), text('2015'),
      heading('Freelance'), text('2014'),
    ],
  });
  await upsert('education', { title: 'Education', status: 'published', contentBlocks: [heading('BA Interaction Design — Delft'), text('2011 – 2014')] });
  await upsert('skills', { title: 'Skills', status: 'published', contentBlocks: [heading('Design'), list('Figma', 'Prototyping'), heading('Code'), text('TypeScript, CSS')] });
  await upsert('contact', {
    title: 'Contact', status: 'published',
    contentBlocks: [link('ana@example.com', 'mailto:ana@example.com'), link('GitHub', 'https://github.com/vita-example'), link('Not shown', 'javascript:alert(1)')],
  });

  cpSync(resolve(import.meta.dirname, '..', '..', '..', '..', 'free-themes', 'vita'), join(dirname(process.env.MAYO_E2E_STATE!), 'themes', 'vita'), { recursive: true });
  const themes = (await ok(await api.get('/api/v1/themes'), 'list themes')) as { data: Array<{ slug: string; type?: string }> | { items: Array<{ slug: string; type?: string }> } };
  const items = Array.isArray(themes.data) ? themes.data : themes.data.items;
  expect(items.find((t) => t.slug === 'vita')?.type).toBe('astro');
  await ok(await api.post('/api/v1/themes/vita/activate', { data: {} }), 'activate vita');
});

test.afterAll(async () => {
  // The pages and terms are Vita's own; take them away so later suites see the usual site.
  for (const id of createdPages) await api?.delete(`/api/v1/content/page/${id}`);
  for (const id of createdTerms) await api?.delete(`/api/v1/taxonomies/terms/${id}`);
  await api?.post('/api/v1/themes/default/activate', { data: {} });
  await api?.dispose();
});

test.use({ storageState: { cookies: [], origins: [] } });

for (const [name, path, status, body] of [
  ['home', '/', 200, 'Vita booking app case study'],
  ['experience', '/experience', 200, 'Northwind'],
  ['skills', '/skills', 200, 'Prototyping'],
  ['post', '/post/vita-booking-app', 200, 'VITA-POST-BODY'],
  ['page', '/vita-test-page', 200, 'VITA-PAGE-BODY'],
  ['search', '/search?q=Vita', 200, 'Vita booking app case study'],
  ['404', '/no-such-page-vita', 404, 'This page is not here'],
] as const) {
  test(`Vita ${name} renders`, async ({ page }, testInfo) => {
    const res = await page.goto(path);
    expect(res?.status()).toBe(status);
    await expect(page.locator('main#main')).toContainText(body);
    await expect(page.locator('h1')).toHaveCount(1);
    await expect(page.locator('link[href="/vita/vita.css"]')).toHaveCount(1);
    expect(await page.locator('script:not([src]):not([type="application/ld+json"])').count(), 'inline scripts').toBe(0);
    await expectAccessible(page, testInfo);
  });
}

test('Vita front page shows contact links, the print button, experience, education, skills and work', async ({ page }) => {
  await page.goto('/');
  const contact = page.locator('.hero .contact-links a');
  await expect(contact).toHaveCount(2);
  await expect(contact.nth(0)).toHaveAttribute('href', 'mailto:ana@example.com');
  await expect(contact.nth(1)).toHaveAttribute('href', 'https://github.com/vita-example');
  await expect(page.locator('.hero button[data-vita-print]')).toBeVisible();
  const experience = page.locator('section[aria-labelledby="experience-title"]');
  await expect(experience.locator('.timeline-item')).toHaveCount(4);
  await expect(experience.locator('.timeline-title').first()).toContainText('Lead Designer');
  await expect(experience.locator('.timeline-org').first()).toContainText('Northwind');
  await expect(experience.locator('.timeline-period').first()).toHaveText('2021 – now · Remote');
  await expect(experience.locator('.more a')).toHaveAttribute('href', '/experience');
  await expect(page.locator('section[aria-labelledby="education-title"] .timeline-org')).toContainText(['Delft']);
  await expect(page.locator('.skill-name')).toHaveText(['Design', 'Code']);
  await expect(page.locator('.chips li')).toHaveText(['Figma', 'Prototyping', 'TypeScript', 'CSS']);
  await expect(page.locator('.work .entry-title', { hasText: 'Vita booking app case study' })).toHaveCount(1);
});

test('Vita experience page lists every entry with points', async ({ page }) => {
  await page.goto('/experience');
  await expect(page.locator('.timeline-item')).toHaveCount(5);
  await expect(page.locator('.timeline-points li')).toHaveText(['Built the design system', 'Hired 4 designers']);
  await expect(page.locator('.lede')).toHaveText('Ten years of product design.');
});

test('Vita print styles hide the navigation and spell out web links', async ({ page }) => {
  await page.goto('/');
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('.site-header')).toBeHidden();
  await expect(page.locator('.print-button')).toBeHidden();
  await expect(page.locator('.work')).toBeHidden();
  const web = page.locator('.contact-links a[data-print-href]');
  await expect(web).toHaveAttribute('data-print-href', 'github.com/vita-example');
  expect(await web.evaluate((a) => getComputedStyle(a, '::after').content)).not.toBe('none');
});

test('Vita dark mode keeps readable colours', async ({ browser }, testInfo) => {
  const context = await browser.newContext({ colorScheme: 'dark' });
  const page = await context.newPage();
  await page.goto(`${process.env.MAYO_E2E_URL}/`);
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgb(18, 20, 23)');
  await expectAccessible(page, testInfo);
  await context.close();
});
