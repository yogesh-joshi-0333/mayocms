// Captures the website and README screenshots from a real, temporary Mayo site with made-up demo content.
// Usage (after `npm run build`): node scripts/site-screenshots.mjs
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const core = join(root, 'packages', 'core');
const out = join(root, 'docs', 'site', 'homepage', 'img');
const require = createRequire(join(core, 'package.json'));
const { chromium, request } = require('@playwright/test');
const sharp = require('sharp');

const cli = join(core, 'dist', 'server', 'cli.js');
if (!existsSync(cli)) throw new Error('dist/ is missing: run `npm run build` first.');

const freePort = () =>
  new Promise((ok, fail) => {
    const srv = createServer().once('error', fail);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => ok(port));
    });
  });

const siteDir = mkdtempSync(join(tmpdir(), 'mayo-shots-'));
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, [cli, 'start'], {
  cwd: siteDir,
  env: { ...process.env, MAYO_SITE_DIR: siteDir, HOST: '127.0.0.1', PORT: String(port), SITE_URL: base, LOG_LEVEL: 'silent' },
  stdio: 'ignore',
});

/** A soft abstract cover image, so no stock photos (and no licences) are needed. */
const cover = (a, b) =>
  sharp(
    Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="1600" height="900" fill="url(#g)"/><circle cx="1180" cy="240" r="300" fill="#fff" opacity=".18"/><circle cx="420" cy="720" r="420" fill="#000" opacity=".12"/></svg>`
    )
  )
    .jpeg({ quality: 86 })
    .toBuffer();

const text = (t) => ({ type: 'paragraph', content: [{ type: 'text', text: t }] });
const heading = (t) => ({ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: t }] });

try {
  let healthy = false;
  for (let i = 0; i < 150 && !healthy; i++) {
    healthy = await fetch(`${base}/api/v1/setup/health`).then((r) => r.ok, () => false);
    if (!healthy) await new Promise((r) => setTimeout(r, 200));
  }
  if (!healthy) throw new Error('Mayo did not start within 30s.');
  mkdirSync(out, { recursive: true });

  // Uses the installed Chrome when Playwright's own browser is not downloaded.
  const browser = await chromium.launch().catch(() => chromium.launch({ channel: 'chrome' }));
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1.5, reducedMotion: 'reduce', baseURL: base });
  // The website shows its own beta notice, so hide the one inside the admin.
  await context.addInitScript((key) => window.localStorage.setItem(key, '1'), 'mayo.betaNoticeDismissed');
  const page = await context.newPage();
  const shot = async (name, width = 1600) => {
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(600);
    const png = await page.screenshot();
    await sharp(png).resize({ width, withoutEnlargement: true }).webp({ quality: 82 }).toFile(join(out, `${name}.webp`));
    console.log('saved', `${name}.webp`);
  };


  // Made-up demo account for this throwaway site.
  const password = `Demo-${Math.random().toString(36).slice(2)}-9A!`;
  const api = await request.newContext({ baseURL: base, extraHTTPHeaders: { Origin: base } });
  const must = async (res, what) => {
    if (!res.ok()) throw new Error(`${what}: ${res.status()} ${await res.text()}`);
    return res.json().catch(() => ({}));
  };
  const setupCode = readFileSync(join(siteDir, 'data', 'setup-token'), 'utf8').trim();
  await must(
    await api.post('/api/v1/setup/install', {
      headers: { 'X-Mayo-Setup-Token': setupCode },
      data: { siteTitle: 'Lumen Studio', tagline: 'Design notes from a small studio', adminUsername: 'maya', adminEmail: 'maya@example.com', adminPassword: password, databaseType: 'sqlite' },
    }),
    'install'
  );
  await must(await api.post('/api/v1/auth/login', { data: { email: 'maya@example.com', password } }), 'login');

  const posts = [
    ['Designing calm interfaces', 'calm-interfaces', 'Fewer choices, clearer pages: how we design screens people can read in one pass.', '#1f6f8b', '#99d5c9'],
    ['A brand system in one afternoon', 'brand-system', 'Colour, type and spacing rules small teams can keep without a design department.', '#7b2d8e', '#f29e4c'],
    ['Why we publish less, and better', 'publish-less', 'One useful article a month beats four thin ones. Here is our editorial checklist.', '#2b3a67', '#e4572e'],
  ];
  for (const [title, slug, excerpt, a, b] of posts) {
    const media = await must(
      await api.post('/api/v1/media/upload', { multipart: { file: { name: `${slug}.jpg`, mimeType: 'image/jpeg', buffer: await cover(a, b) } } }),
      'upload'
    );
    const item = media.data?.media ?? media.data;
    await must(
      await api.post('/api/v1/content/post', {
        data: {
          title,
          slug,
          excerpt,
          status: 'published',
          featuredImageId: item?.id,
          contentBlocks: [text(excerpt), heading('Start with the reader'), text('Write down the one thing a visitor should do on the page, then remove whatever does not help them do it.'), heading('Keep a short checklist'), text('Readable type, real headings, useful alt text and a clear next step.')],
        },
      }),
      `post ${slug}`
    );
  }
  for (const [title, slug] of [['About', 'about-us'], ['Services', 'services'], ['Contact us', 'contact-us']]) {
    await must(await api.post('/api/v1/content/page', { data: { title, slug, status: 'published', contentBlocks: [text(`${title} page of the demo studio.`)] } }), `page ${slug}`);
  }
  await context.addCookies((await api.storageState()).cookies);

  const admin = [
    ['admin-dashboard', '/admin'],
    ['admin-theme-builder', '/admin/theme-builder'],
    ['admin-post-types', '/admin/schema'],
  ];
  for (const [name, path] of admin) {
    await page.goto(path);
    await page.locator('main h1, main h2').first().waitFor();
    await shot(name);
  }

  // The post editor, opened from the list.
  await page.goto('/admin/content/post');
  await page.getByRole('button', { name: 'Edit Designing calm interfaces' }).click();
  await page.locator('.ProseMirror').waitFor();
  await shot('admin-editor');

  await api.dispose();

  // The image social networks show for a shared link (1200 x 630).
  const card = await browser.newPage({ viewport: { width: 1200, height: 630 } });
  const hero = (await sharp(join(out, 'admin-dashboard.webp')).resize({ width: 900 }).png().toBuffer()).toString('base64');
  await card.setContent(
    `<body style="margin:0;width:1200px;height:630px;overflow:hidden;background:#111114;color:#f1efe8;font-family:system-ui,Segoe UI,sans-serif">
      <div style="position:absolute;left:64px;top:64px;width:520px">
        <div style="display:flex;align-items:center;gap:14px;font-size:34px;font-weight:800"><span style="display:inline-block;width:44px;height:44px;border-radius:11px;background:#f5b700"></span>Mayo</div>
        <div style="margin-top:56px;font-size:58px;line-height:1.08;font-weight:800;letter-spacing:-1px">The open-source CMS for modern JavaScript</div>
        <div style="margin-top:28px;font-size:25px;color:#a9a7b0">One Node.js process. SQLite. Sandboxed plugins.</div>
      </div>
      <img src="data:image/png;base64,${hero}" style="position:absolute;left:640px;top:110px;width:820px;border-radius:16px;box-shadow:0 30px 80px rgba(0,0,0,.6)">
    </body>`
  );
  await card.screenshot({ path: join(out, 'og.png') });
  await browser.close();

  // The premium themes ship their own screenshots.
  for (const theme of ['studio', 'journal', 'launch', 'practice', 'bistro', 'atelier', 'loom', 'volt', 'botanica', 'carved', 'gilt', 'pantry', 'foundry', 'stride', 'kindling']) {
    // Paid themes live in the private mayo-premium repository; without it their images stay as they are.
    const src = join(process.env.MAYO_PREMIUM_DIR ?? '', theme, 'screenshots', 'home.png');
    if (existsSync(src)) await sharp(src).resize({ width: 960, height: 720, fit: 'cover', position: 'top' }).webp({ quality: 82 }).toFile(join(out, `theme-${theme}.webp`));
  }
  cpSync(join(root, 'docs', 'site', 'public', 'favicon.svg'), join(out, 'logo.svg'));
} finally {
  server.kill();
  await new Promise((r) => setTimeout(r, 500));
  rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
