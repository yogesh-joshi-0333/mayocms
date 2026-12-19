#!/usr/bin/env node
// Times the main pages of a throwaway site with many posts, and fails when one is over its budget.
// Run after `npm run build`:  npm run speed [-- --posts 100000]
// Budgets are generous (several times a normal desktop) so only real regressions fail.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const core = join(dirname(fileURLToPath(import.meta.url)), '..', 'packages', 'core');
const flag = process.argv.indexOf('--posts');
const total = flag > 0 ? Math.max(1000, Number(process.argv[flag + 1]) || 0) : 20_000;
const site = mkdtempSync(join(tmpdir(), 'mayo-speed-'));
process.env.MAYO_SITE_DIR = site;
process.env.DATABASE_PATH = join(site, 'data', 'mayo.db');
process.env.LOG_LEVEL = 'silent';
const load = (file) => import(pathToFileURL(resolve(core, 'dist', 'server', file)).href);

const { createApp } = await load('app.js');
const { getDatabase, schemaFor, closeDatabase } = await load('db/client.js');
const { ensureFtsIndex } = await load('services/content/search-service.js');
const pino = createRequire(join(core, 'package.json'))('pino');
const server = (await createApp({ logger: pino({ level: 'silent' }) })).listen(0);
await new Promise((done) => server.once('listening', done));
const base = `http://127.0.0.1:${server.address().port}`;
await fetch(`${base}/api/v1/setup/install`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Origin: base, 'X-Mayo-Setup-Token': readFileSync(join(site, 'data', 'setup-token'), 'utf8').trim() },
  body: JSON.stringify({ siteTitle: 'Speed', adminUsername: 'admin', adminEmail: 'a@speed.test', adminPassword: 'Password123' }),
});

const conn = getDatabase();
const { posts, users } = schemaFor(conn.db);
const [admin] = conn.db.select().from(users).all();
const words = ['garden', 'river', 'mountain', 'coffee', 'engine', 'music', 'travel', 'design', 'market', 'winter'];
conn.sqlite.exec('BEGIN');
for (let i = 0; i < total; i += 200) {
  const rows = [];
  for (let n = i; n < Math.min(i + 200, total); n++) {
    const at = new Date(Date.UTC(2020, 0, 1) + n * 60_000).toISOString();
    const text = `${words[n % 10]} ${words[(n * 7) % 10]} story number ${n}. `.repeat(20);
    rows.push({ id: `s${n}`, postTypeSlug: 'post', title: `${words[n % 10]} post ${n}`, slug: `speed-${n}`, contentBlocks: JSON.stringify([{ type: 'paragraph', content: [{ type: 'text', text }] }]), status: 'published', authorId: admin.id, publishedAt: at, createdAt: at, updatedAt: at });
  }
  conn.db.insert(posts).values(rows).run();
}
conn.sqlite.exec('COMMIT');
conn.sqlite.exec('DROP TABLE IF EXISTS posts_fts');
ensureFtsIndex(conn.sqlite);

// path, budget in milliseconds for 20,000 posts (scaled up for larger sites)
const budgets = [['/', 1500], ['/post', 800], ['/post/speed-5', 500], ['/search?q=coffee', 1500], ['/feed.xml', 500], ['/sitemap.xml', 2000], ['/api/v1/content/post', 800], ['/wp-json/wp/v2/posts', 500]];
const scale = Math.max(1, total / 20_000);
let slow = 0;
console.log(`${total} posts`);
for (const [path, budget] of budgets) {
  const limit = Math.round(budget * scale);
  const started = performance.now();
  const res = await fetch(base + path);
  await res.arrayBuffer();
  const took = Math.round(performance.now() - started);
  const ok = res.ok && took <= limit;
  if (!ok) slow += 1;
  console.log(`${ok ? 'ok  ' : 'SLOW'} ${String(took).padStart(6)} ms  (limit ${limit})  ${res.status}  ${path}`);
}
server.close();
closeDatabase();
rmSync(site, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
process.exit(slow ? 1 : 0);
