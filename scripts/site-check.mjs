// Checks the static website in a real browser: axe accessibility, horizontal overflow and console errors,
// in light and dark, desktop and mobile. Usage: node scripts/site-check.mjs [folder-for-page-images]
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(repo, 'packages', 'core', 'package.json'));
const { chromium } = require('@playwright/test');
const AxeBuilder = require('@axe-core/playwright').default;
const sharp = require('sharp');
const root = join(repo, 'docs', 'site', 'homepage');
const shots = process.argv[2];
const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.png': 'image/png', '.xml': 'application/xml', '.txt': 'text/plain' };

const server = createServer((req, res) => {
  let file = join(root, decodeURIComponent(req.url.split('?')[0]));
  if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
  if (!existsSync(file)) {
    res.statusCode = 404;
    return res.end();
  }
  res.setHeader('content-type', types[extname(file)] ?? 'application/octet-stream');
  res.end(readFileSync(file));
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch().catch(() => chromium.launch({ channel: 'chrome' }));
let problems = 0;

for (const scheme of ['light', 'dark']) {
  for (const [width, device] of [[1366, 'desktop'], [360, 'mobile']]) {
    const context = await browser.newContext({ viewport: { width, height: 800 }, colorScheme: scheme });
    const page = await context.newPage();
    const errors = [];
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    for (const path of ['/', '/themes/', '/demo/', '/security/']) {
      await page.goto(base + path);
      await page.evaluate(() => document.querySelectorAll('img[loading]').forEach((i) => (i.loading = 'eager')));
      await page.waitForLoadState('networkidle');
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      const broken = await page.evaluate(() => [...document.images].filter((i) => !i.naturalWidth).map((i) => i.src));
      const { violations } = await new AxeBuilder({ page }).analyze();
      const found = violations.map((v) => `${v.id} (${v.nodes.length}) ${v.nodes[0].target}`);
      if (overflow > 0 || broken.length || found.length) problems++;
      console.log(scheme, device, path, `overflow=${Math.max(0, overflow)} broken=${broken.length} axe=${found.join(' | ') || 'ok'}`);
      if (shots && ((scheme === 'light' && device === 'desktop') || (scheme === 'dark' && device === 'mobile'))) {
        const png = await page.screenshot({ fullPage: true });
        await sharp(png)
          .resize({ width: device === 'desktop' ? 800 : 360, withoutEnlargement: true })
          .jpeg({ quality: 70 })
          .toFile(join(shots, `${device}-${path.replaceAll('/', '') || 'home'}.jpg`));
      }
    }
    if (errors.length) {
      problems++;
      console.log('console errors:', errors);
    }
    await context.close();
  }
}
await browser.close();
server.close();
process.exitCode = problems ? 1 : 0;
