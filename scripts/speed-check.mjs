#!/usr/bin/env node
// Times the main pages of a throwaway site with many posts, and fails when one is over its budget.
// Run after `npm run build`:  npm run speed [-- --posts 100000] [-- --runs 3] [-- --json]
// Budgets are generous (several times a normal desktop) so only real regressions fail.
// Each address gets one warm-up visit (its status counts, its time does not), then is
// timed --runs times (default 3) and judged on the median, so one hiccup cannot fail
// a weekly job (tasks 123-125). --json prints one machine-readable line for CI to keep
// and compare week to week. Peak RSS over 1 GB also fails (task 124).
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const USAGE = 'Usage: node scripts/speed-check.mjs [--posts 1000-100000] [--runs 1-10] [--json]';
/** The largest site task 125 asks for; a typo with an extra zero must not fill the disk. */
export const MAX_POSTS = 100_000;
export const RSS_LIMIT_MB = 1024;

function usageError(message) {
  const error = new Error(`${message}\n${USAGE}`);
  error.exitCode = 2;
  return error;
}

/**
 * Checked options, or a usage error. Junk used to fall back silently (a mistyped
 * --post seeded the default 20,000 and published numbers for the wrong site size,
 * and --posts 1000000 seeded a million posts into the throwaway folder).
 */
export function parseSpeedArgs(argv) {
  const options = { posts: 20_000, runs: 3, json: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--json') {
      options.json = true;
      continue;
    }
    if (arg !== '--posts' && arg !== '--runs') throw usageError(`Unknown option ${arg}.`);
    const value = argv[++i];
    if (value === undefined || !/^\d+$/.test(value)) throw usageError(`${arg} needs a whole number.`);
    const number = Number(value);
    if (arg === '--posts') {
      if (number < 1000 || number > MAX_POSTS) throw usageError(`--posts must be between 1,000 and ${MAX_POSTS.toLocaleString('en-US')}.`);
      options.posts = number;
    } else {
      if (number < 1 || number > 10) throw usageError('--runs must be between 1 and 10.');
      options.runs = number;
    }
  }
  return options;
}

/** The median run: the middle time, or the mean of the middle pair for an even count. */
export function medianMs(timesMs) {
  if (timesMs.length === 0) throw new Error('medianMs needs at least one time.');
  const sorted = [...timesMs].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : Math.round((sorted[middle - 1] + sorted[middle]) / 2);
}

/** A path is within budget only when every visit answered 2xx and the median fits. */
export function judgePath({ timesMs, statuses, limitMs }) {
  const median = medianMs(timesMs);
  return { medianMs: median, ok: statuses.every((status) => status >= 200 && status < 300) && median <= limitMs };
}

/**
 * Peak RSS against the 1 GB the load smoke must run within (task 124). Growth to
 * the peak is reported, not gated here: this short check fills caches on a small
 * base, so task 123's soak growth limit needs a soak loop, not this number.
 */
export function rssVerdict({ beforeBytes, peakBytes }) {
  const rssMb = Math.round(peakBytes / 1024 / 1024);
  return {
    rssMb,
    rssLimitMb: RSS_LIMIT_MB,
    rssGrowthPct: beforeBytes > 0 ? Math.round(((peakBytes - beforeBytes) / beforeBytes) * 1000) / 10 : 0,
    ok: rssMb <= RSS_LIMIT_MB,
  };
}

async function main(argv) {
  const { posts: total, runs, json: asJson } = parseSpeedArgs(argv);
  const core = join(dirname(fileURLToPath(import.meta.url)), '..', 'packages', 'core');
  const site = mkdtempSync(join(tmpdir(), 'mayo-speed-'));
  process.env.MAYO_SITE_DIR = site;
  process.env.DATABASE_PATH = join(site, 'data', 'mayo.db');
  process.env.LOG_LEVEL = 'silent';
  const load = (file) => import(pathToFileURL(resolve(core, 'dist', 'server', file)).href);

  let server;
  let closeDatabase;
  let peakRss = process.memoryUsage().rss;
  const sampleRss = () => {
    peakRss = Math.max(peakRss, process.memoryUsage().rss);
  };
  try {
    const { createApp } = await load('app.js');
    const dbClient = await load('db/client.js');
    closeDatabase = dbClient.closeDatabase;
    const { ensureFtsIndex } = await load('services/content/search-service.js');
    const pino = createRequire(join(core, 'package.json'))('pino');
    server = (await createApp({ logger: pino({ level: 'silent' }) })).listen(0);
    await new Promise((done) => server.once('listening', done));
    const base = `http://127.0.0.1:${server.address().port}`;
    const installed = await fetch(`${base}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base, 'X-Mayo-Setup-Token': readFileSync(join(site, 'data', 'setup-token'), 'utf8').trim() },
      body: JSON.stringify({ siteTitle: 'Speed', adminUsername: 'admin', adminEmail: 'a@speed.test', adminPassword: 'Password123' }),
    });
    if (!installed.ok) throw new Error(`Install failed with ${installed.status}: ${(await installed.text()).slice(0, 200)}`);
    await installed.arrayBuffer();
    sampleRss();

    const conn = dbClient.getDatabase();
    const { posts, users } = dbClient.schemaFor(conn.db);
    const [admin] = conn.db.select().from(users).all();
    if (!admin) throw new Error('Install left no admin user to author the seeded posts.');
    const words = ['garden', 'river', 'mountain', 'coffee', 'engine', 'music', 'travel', 'design', 'market', 'winter'];
    conn.sqlite.exec('BEGIN');
    try {
      for (let i = 0; i < total; i += 200) {
        const rows = [];
        for (let n = i; n < Math.min(i + 200, total); n++) {
          const at = new Date(Date.UTC(2020, 0, 1) + n * 60_000).toISOString();
          const text = `${words[n % 10]} ${words[(n * 7) % 10]} story number ${n}. `.repeat(20);
          rows.push({ id: `s${n}`, postTypeSlug: 'post', title: `${words[n % 10]} post ${n}`, slug: `speed-${n}`, contentBlocks: JSON.stringify([{ type: 'paragraph', content: [{ type: 'text', text }] }]), status: 'published', authorId: admin.id, publishedAt: at, createdAt: at, updatedAt: at });
        }
        conn.db.insert(posts).values(rows).run();
        sampleRss();
      }
      conn.sqlite.exec('COMMIT');
    } catch (error) {
      conn.sqlite.exec('ROLLBACK');
      throw error;
    }
    conn.sqlite.exec('DROP TABLE IF EXISTS posts_fts');
    ensureFtsIndex(conn.sqlite);
    sampleRss();

    // path, budget in milliseconds for 20,000 posts (scaled up for larger sites)
    const budgets = [['/', 1500], ['/post', 800], ['/post/speed-5', 500], ['/search?q=coffee', 1500], ['/feed.xml', 500], ['/sitemap.xml', 2000], ['/api/v1/content/post', 800], ['/wp-json/wp/v2/posts', 500]];
    const scale = Math.max(1, total / 20_000);
    let slow = 0;
    const rssBefore = process.memoryUsage().rss;
    const results = [];
    if (!asJson) console.log(`${total} posts, ${runs} run(s) per address after one warm-up, median judged`);
    for (const [path, budget] of budgets) {
      const limit = Math.round(budget * scale);
      const times = [];
      const statuses = [];
      const warmUp = await fetch(base + path);
      await warmUp.arrayBuffer();
      statuses.push(warmUp.status);
      sampleRss();
      for (let run = 0; run < runs; run++) {
        const started = performance.now();
        const res = await fetch(base + path);
        await res.arrayBuffer();
        statuses.push(res.status);
        times.push(Math.round(performance.now() - started));
        sampleRss();
      }
      const { medianMs: median, ok } = judgePath({ timesMs: times, statuses, limitMs: limit });
      if (!ok) slow += 1;
      results.push({ path, status: statuses[statuses.length - 1], statuses, timesMs: times, medianMs: median, limitMs: limit, ok });
      if (!asJson) console.log(`${ok ? 'ok  ' : 'SLOW'} ${String(median).padStart(6)} ms median ${JSON.stringify(times)}  (limit ${limit})  ${statuses.join('/')}  ${path}`);
    }
    sampleRss();
    const rss = rssVerdict({ beforeBytes: rssBefore, peakBytes: peakRss });
    if (!rss.ok) slow += 1;
    if (asJson) console.log(JSON.stringify({ posts: total, runs, rssMb: rss.rssMb, rssLimitMb: rss.rssLimitMb, rssOk: rss.ok, rssGrowthPct: rss.rssGrowthPct, slow, results }));
    else console.log(`Peak RSS ${rss.rssMb} MB (limit ${rss.rssLimitMb} MB)${rss.ok ? '' : ' OVER'}, growth to peak: ${rss.rssGrowthPct}%`);
    return slow ? 1 : 0;
  } finally {
    if (server) {
      server.closeAllConnections?.();
      await new Promise((done) => server.close(done));
    }
    try {
      closeDatabase?.();
    } catch {
      // The database never opened (for example the build is missing); nothing to close.
    }
    // Only ever delete the throwaway folder this run created.
    if (basename(site).startsWith('mayo-speed-')) rmSync(site, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = error?.exitCode ?? 1;
    }
  );
}
