import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test, expect, request, type APIRequestContext, type Page } from '@playwright/test';
import sharp from 'sharp';
import { expectAccessible } from './helpers';

// M4: every paid theme (from the private mayo-premium repository, MAYO_PREMIUM_DIR=<its themes/ folder>;
// without it this file has no tests) is packed with `npm run themes:pack`,
// uploaded and activated through the theme API, then home, a post, a page, search and 404 must
// render with landmarks, no inline scripts and no serious/critical axe violations.
// MAYO_THEME_SCREENSHOTS=1 also saves the marketplace screenshots into <theme>/screenshots/.

const repoRoot = resolve(import.meta.dirname, '..', '..', '..', '..');
const themesDir = process.env.MAYO_PREMIUM_DIR ? resolve(process.env.MAYO_PREMIUM_DIR) : '';
const slugs = themesDir
  ? readdirSync(themesDir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && existsSync(join(themesDir, e.name, 'theme.json')))
      .map((e) => e.name)
  : [];
const screenshots = process.env.MAYO_THEME_SCREENSHOTS === '1';

let api: APIRequestContext;

async function ok<T = { data: Record<string, unknown> }>(res: Awaited<ReturnType<APIRequestContext['post']>>, what: string): Promise<T> {
  if (!res.ok()) throw new Error(`${what}: ${res.status()} ${await res.text()}`);
  return (await res.json()) as T;
}

const text = (t: string) => ({ type: 'paragraph', content: [{ type: 'text', text: t }] });
const heading = (t: string, level = 2) => ({ type: 'heading', attrs: { level }, content: [{ type: 'text', text: t }] });
const cell = (type: string, t: string) => ({ type, attrs: { colspan: 1, rowspan: 1, colwidth: null }, content: [text(t)] });

async function image(name: string, a: string, b: string): Promise<string> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1000"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="1600" height="1000" fill="url(#g)"/><circle cx="1150" cy="380" r="260" fill="${b}" opacity="0.55"/><rect x="180" y="560" width="620" height="240" fill="${a}" opacity="0.6"/></svg>`;
  const png = await sharp(Buffer.from(svg)).png().toBuffer();
  const res = await api.post('/api/v1/media/upload', { multipart: { file: { name: `${name}.png`, mimeType: 'image/png', buffer: png } } });
  return (await ok<{ data: { url: string } }>(res, 'upload image')).data.url;
}

async function seed() {
  // Already seeded (re-run against the same server).
  if ((await api.get('/api/v1/forms/contact')).ok()) return;
  await ok(await api.post('/api/v1/forms', {
    data: {
      name: 'Start a project',
      slug: 'contact',
      fields: [
        { key: 'name', label: 'Your name', type: 'text', required: true },
        { key: 'email', label: 'Email', type: 'email', required: true },
        { key: 'budget', label: 'Budget', type: 'select', options: ['Under 10k', '10k to 50k', '50k+'] },
        { key: 'message', label: 'Tell us about the project', type: 'textarea', required: true },
      ],
    },
  }), 'create form');

  const cats: Record<string, string> = {};
  for (const [name, slug] of [['Work', 'work'], ['Design', 'design'], ['Culture', 'culture'], ['Technology', 'technology']]) {
    const res = await ok<{ data: { term: { id: string } } }>(await api.post('/api/v1/taxonomies/category/terms', { data: { name, slug } }), 'term');
    cats[slug!] = res.data.term.id;
  }

  const imgs = [
    await image('harbour', '#1e3a8a', '#f59e0b'),
    await image('field', '#14532d', '#a3e635'),
    await image('dusk', '#7c2d12', '#f472b6'),
    await image('slate', '#0f172a', '#38bdf8'),
  ];
  const body = (img: string, alt: string) => [
    { type: 'image', attrs: { src: img, alt } },
    text('We started with a week of listening: interviews, a walk through the archive, and a long list of what people actually needed from the brand.'),
    heading('The approach'),
    text('Every decision was tested in the open. Prototypes went in front of real visitors within days, and the useful ideas survived.'),
    { type: 'blockquote', content: [text('Good work is mostly the discipline of removing what is not needed.')] },
    text('The result is quieter, faster and much easier to keep up to date. Lighthouses, harbours and long evenings all made an appearance.'),
  ];
  const posts = [
    ['Rebuilding a harbour museum identity', 'harbour-museum', 'A calmer brand and a site the museum can run on its own.', 'work', 0],
    ['A field guide for slow software', 'slow-software', 'Notes on building tools that respect attention.', 'technology', 1],
    ['The colour of late evenings', 'late-evenings', 'How a palette came out of a week of sunsets.', 'design', 2],
    ['Why our studio closes on Fridays', 'closed-fridays', 'Four-day weeks, two years in.', 'culture', 3],
    ['Typesetting for small screens', 'typesetting-small-screens', 'Measure, rhythm and the thumb.', 'design', 0],
    ['Shipping a design system in six weeks', 'design-system-six-weeks', 'What we kept, what we cut.', 'work', 1],
  ] as const;
  for (const [title, slug, excerpt, cat, img] of posts) {
    await ok(await api.post('/api/v1/content/post', {
      data: { title, slug, excerpt, status: 'published', termIds: [cats[cat]], contentBlocks: body(imgs[img]!, `Abstract artwork for ${title}`) },
    }), `post ${slug}`);
  }
  await ok(await api.post('/api/v1/content/post', {
    data: {
      title: 'Members: our pricing playbook',
      slug: 'members-playbook',
      excerpt: 'The spreadsheet we use to price every project.',
      status: 'published',
      visibility: 'members',
      termIds: [cats.work],
      contentBlocks: [text('SECRET-MEMBERS-BODY: the full playbook.')],
    },
  }), 'members post');

  // Every core block on one page.
  await ok(await api.post('/api/v1/content/page', {
    data: {
      title: 'Everything block',
      slug: 'everything',
      status: 'published',
      contentBlocks: [
        text('A page with every core block.'),
        heading('Columns'),
        { type: 'columns', attrs: { columns: 3, items: ['Research', 'Design', 'Build'] } },
        { type: 'button', attrs: { label: 'Primary action', url: '/contact', style: 'primary' } },
        { type: 'button', attrs: { label: 'Outline action', url: '/about-us', style: 'outline' } },
        { type: 'callout', attrs: { variant: 'info', title: 'Good to know' }, content: [{ type: 'text', text: 'Callouts keep their title.' }] },
        { type: 'hero', attrs: { title: 'A hero block', subtitle: 'With a subtitle', ctaLabel: 'Go', ctaUrl: '/' } },
        { type: 'gallery', attrs: { images: imgs.slice(0, 3).map((url, i) => ({ url, alt: `Gallery image ${i + 1}` })) } },
        { type: 'bulletList', content: [{ type: 'listItem', content: [text('One')] }, { type: 'listItem', content: [text('Two')] }] },
        { type: 'codeBlock', content: [{ type: 'text', text: 'npm run themes:pack' }] },
        {
          type: 'table',
          content: [
            { type: 'tableRow', content: [cell('tableHeader', 'Plan'), cell('tableHeader', 'Price')] },
            { type: 'tableRow', content: [cell('tableCell', 'Starter'), cell('tableCell', 'Free')] },
          ],
        },
        { type: 'form', attrs: { formSlug: 'contact' } },
      ],
    },
  }), 'everything page');
  await ok(await api.post('/api/v1/content/page', {
    data: {
      title: 'A small studio for considered work',
      slug: 'home',
      status: 'published',
      contentBlocks: [
        text('We are designers and engineers who build brands, websites and products for museums, makers and modest software companies.'),
        { type: 'columns', attrs: { columns: 2, items: ['Twelve years, sixty launches.', 'Based by the sea, working everywhere.'] } },
      ],
    },
  }), 'home page');
  // A fresh install already has a Contact page: fill it with the form.
  const pagesList = await ok<{ data: { items: Array<{ id: string; slug: string }> } }>(await api.get('/api/v1/content/page?limit=100'), 'list pages');
  const contact = {
    title: 'Start a project',
    excerpt: 'Tell us what you are making. We reply within two working days.',
    status: 'published',
    contentBlocks: [{ type: 'form', attrs: { formSlug: 'contact' } }],
  };
  const existing = pagesList.data.items.find((p) => p.slug === 'contact');
  await ok(existing
    ? await api.patch(`/api/v1/content/page/${existing.id}`, { data: contact })
    : await api.post('/api/v1/content/page', { data: { ...contact, slug: 'contact' } }), 'contact page');

  const model = async (slug: string, label: string, fields: Array<[string, string]>, records: Array<Record<string, unknown>>) => {
    await ok(await api.post('/api/v1/schema/models', {
      data: { slug, label, publicRead: true, fields: fields.map(([name, type]) => ({ name, label: name, type })) },
    }), `model ${slug}`);
    for (const r of records) await ok(await api.post(`/api/v1/models/${slug}`, { data: r }), `record ${slug}`);
  };
  await model('service', 'Services', [['title', 'text'], ['summary', 'text']], [
    { title: 'Brand identity', summary: 'Names, marks, voice and the systems that hold them together.' },
    { title: 'Websites', summary: 'Fast, accessible sites your team can actually edit.' },
    { title: 'Product design', summary: 'Interfaces for tools people use all day.' },
  ]);
  await model('testimonial', 'Testimonials', [['quote', 'text'], ['author', 'text'], ['role', 'text']], [
    { quote: 'They made the hard decisions feel obvious.', author: 'Ana Ruiz', role: 'Director, Harbour Museum' },
    { quote: 'Our editors publish in minutes instead of days.', author: 'Tom Okafor', role: 'Head of Digital, Fieldwork' },
  ]);
  await model('plan', 'Plans', [['name', 'text'], ['price', 'text'], ['period', 'text'], ['description', 'text'], ['features', 'text'], ['featured', 'boolean'], ['cta_label', 'text'], ['cta_url', 'text'], ['position', 'number']], [
    { name: 'Starter', price: '0', period: 'month', description: 'For side projects.', features: 'One site\nCommunity support\nCore blocks', cta_label: 'Start free', cta_url: '/register', position: 1 },
    { name: 'Team', price: '29', period: 'month', description: 'For growing teams.', features: 'Five sites\nEmail support\nMembers-only content\nCustom domains', featured: true, cta_label: 'Try Team', cta_url: '/register', position: 2 },
    { name: 'Scale', price: '99', period: 'month', description: 'For agencies.', features: 'Unlimited sites\nPriority support\nSSO', cta_label: 'Talk to us', cta_url: '/contact', position: 3 },
  ]);
  await model('faq', 'FAQ', [['question', 'text'], ['answer', 'text']], [
    { question: 'Can I cancel any time?', answer: 'Yes. Plans are monthly and you keep your content.' },
    { question: 'Do you offer discounts for charities?', answer: 'Yes, 50% off every plan.' },
  ]);
  await model('feature', 'Features', [['title', 'text'], ['description', 'text']], [
    { title: 'Instant pages', description: 'Server-rendered and cached, with no client framework.' },
    { title: 'Members built in', description: 'Lock any post or page to signed-in members.' },
    { title: 'Your brand', description: 'Colour, logo and menus from the customiser.' },
  ]);

  const items = [
    { id: 'm1', label: 'Work', url: '/category/work' },
    { id: 'm2', label: 'Journal', url: '/category/design' },
    { id: 'm3', label: 'About', url: '/about-us' },
    { id: 'm4', label: 'Contact', url: '/contact' },
  ];
  await ok(await api.post('/api/v1/menus', { data: { name: 'Header', location: 'header', items } }), 'header menu');
  await ok(await api.post('/api/v1/menus', { data: { name: 'Footer', location: 'footer', items: items.slice(2).map((i) => ({ ...i, id: `f${i.id}` })) } }), 'footer menu');

  await ok(await api.put('/api/v1/settings', {
    data: { siteTitle: 'Northlight', siteTagline: 'We design calm, durable brands and websites.', brandName: 'Northlight', primaryColor: '#c2410c', registrationOpen: true, commentsEnabled: true },
  }), 'settings');
}

async function checkLandmarks(page: Page) {
  await expect(page.locator('header').first()).toBeVisible();
  await expect(page.locator('main#main')).toHaveCount(1);
  await expect(page.locator('footer').last()).toBeAttached();
  await expect(page.locator('h1')).toHaveCount(1);
  await expect(page.locator('a.skip-link[href="#main"]')).toHaveCount(1);
  // CSP script-src 'self': no inline executable scripts.
  const inline = await page.locator('script:not([src]):not([type="application/ld+json"])').count();
  expect(inline, 'inline <script> elements').toBe(0);
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  test.setTimeout(600_000);
  const pack = spawnSync(process.execPath, [join(repoRoot, 'scripts', 'themes-pack.mjs')], { cwd: repoRoot, encoding: 'utf8' });
  expect(pack.status, `${pack.stdout}\n${pack.stderr}`).toBe(0);
  for (const slug of slugs) expect(pack.stdout).toMatch(new RegExp(`${slug} [\\d.]+\\n\\s+zip:.*\\n\\s+sha256: [0-9a-f]{64}`));

  // Prebuilt (astro-ssr) themes import `mayocms/theme` at runtime, resolved from the site folder's
  // node_modules as in a create-mayo install; the temporary e2e site folder has none.
  const siteModules = join(dirname(process.env.MAYO_E2E_STATE!), 'node_modules');
  if (!existsSync(join(siteModules, 'mayocms'))) {
    mkdirSync(siteModules, { recursive: true });
    symlinkSync(resolve(import.meta.dirname, '..', '..'), join(siteModules, 'mayocms'), process.platform === 'win32' ? 'junction' : 'dir');
  }

  const baseURL = process.env.MAYO_E2E_URL!;
  api = await request.newContext({ baseURL, storageState: process.env.MAYO_E2E_STATE, extraHTTPHeaders: { Origin: baseURL } });
  await seed();
});

test.afterAll(async () => {
  await api?.post('/api/v1/themes/default/activate', { data: {} });
  await api?.dispose();
});

for (const slug of slugs) {
  test.describe(`premium theme ${slug}`, () => {
    test.use({ storageState: { cookies: [], origins: [] } });

    test.beforeAll(async () => {
      test.setTimeout(120_000);
      const version = JSON.parse(readFileSync(join(themesDir, slug, 'theme.json'), 'utf8')).version as string;
      const zip = readFileSync(join(themesDir, 'dist', `${slug}-${version}.zip`));
      const up = await api.post('/api/v1/themes/upload', { multipart: { confirmSha256: createHash('sha256').update(zip).digest('hex'), file: { name: `${slug}.zip`, mimeType: 'application/zip', buffer: zip } } });
      expect([201, 409]).toContain(up.status());
      await ok(await api.post(`/api/v1/themes/${slug}/activate`, { data: {} }), `activate ${slug}`);
    });

    const pages = [
      ['home', '/', 200],
      ['post', '/post/harbour-museum', 200],
      ['page', '/everything', 200],
      ['search', '/search?q=lighthouses', 200],
      ['404', '/this-page-does-not-exist', 404],
    ] as const;
    for (const [name, path, status] of pages) {
      test(`${name} renders accessibly`, async ({ page }, testInfo) => {
        const res = await page.goto(path);
        expect(res?.status()).toBe(status);
        await checkLandmarks(page);
        await expectAccessible(page, testInfo);
        if (name === 'search') await expect(page.locator('main')).toContainText('Rebuilding a harbour museum identity');
        if (name === 'page') {
          await expect(page.locator('main table th[scope="col"]').first()).toBeVisible();
          await expect(page.locator('main form[data-mayo-form="contact"] label', { hasText: 'Email' })).toBeVisible();
        }
      });
    }

    test('dark mode has no serious axe violations', async ({ browser }, testInfo) => {
      const context = await browser.newContext({ colorScheme: 'dark', reducedMotion: 'reduce' });
      const page = await context.newPage();
      for (const path of ['/', '/post/harbour-museum']) {
        await page.goto(path);
        await expectAccessible(page, testInfo);
      }
      await context.close();
    });

    test('320 px width has no horizontal scroll (WCAG reflow)', async ({ browser }) => {
      const context = await browser.newContext({ viewport: { width: 320, height: 640 } });
      const page = await context.newPage();
      for (const path of ['/', '/post/harbour-museum', '/everything']) {
        await page.goto(path);
        expect(await page.evaluate(() => document.documentElement.scrollWidth), path).toBeLessThanOrEqual(320);
      }
      await context.close();
    });

    test('members-only post is locked for visitors and open for signed-in members', async ({ page, browser }) => {
      await page.goto('/post/members-playbook');
      await expect(page.locator('main')).not.toContainText('SECRET-MEMBERS-BODY');
      await expect(page.getByRole('link', { name: 'Sign in to read' })).toHaveAttribute('href', /\/login\?next=/);
      const member = await browser.newContext({ storageState: process.env.MAYO_E2E_STATE });
      const memberPage = await member.newPage();
      await memberPage.goto('/post/members-playbook');
      await expect(memberPage.locator('main')).toContainText('SECRET-MEMBERS-BODY');
      await member.close();
    });

    if (screenshots) {
      test('marketplace screenshots', async ({ browser }) => {
        const dir = join(themesDir, slug, 'screenshots');
        mkdirSync(dir, { recursive: true });
        const shots = [
          ['home', '/', { width: 1440, height: 900 }, 'light'],
          ['home-dark', '/', { width: 1440, height: 900 }, 'dark'],
          ['post', '/post/harbour-museum', { width: 1440, height: 900 }, 'light'],
          ['mobile', '/', { width: 390, height: 844 }, 'light'],
        ] as const;
        for (const [name, path, viewport, colorScheme] of shots) {
          const context = await browser.newContext({ viewport, colorScheme, reducedMotion: 'reduce', deviceScaleFactor: 1 });
          const page = await context.newPage();
          await page.goto(path);
          // Full-page shots: load lazy images below the fold too.
          await page.evaluate(() => document.querySelectorAll('img[loading="lazy"]').forEach((i) => ((i as HTMLImageElement).loading = 'eager')));
          await page.waitForLoadState('networkidle');
          await page.waitForFunction(() => Array.from(document.images).every((i) => i.complete));
          await page.screenshot({ path: join(dir, `${name}.png`), fullPage: true });
          await context.close();
        }
      });
    }
  });
}
