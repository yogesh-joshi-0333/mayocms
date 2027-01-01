// @ts-check
/**
 * Page Counts: privacy-friendly visitor counts.
 *
 * Listens to Mayo's `page_view` action (a person opened a public HTML page; bots, prefetches, the admin and the
 * API are already left out by Mayo). The payload is only `{ path, referrerHost, country }`: no IP address, cookie,
 * user agent or query string ever reaches the plugin, and it stores nothing about the visitor. `country` is a
 * two-letter code only when the host/CDN in front of Mayo sends one; it is never worked out from an address.
 *
 * One record per day and thing counted, in its own model `count`:
 * - `kind: total`    all views of the day,
 * - `kind: page`     views of one page address,
 * - `kind: referrer` views that came from a link on another site (its host, without `www.`),
 * - `kind: source`   where the visit came from, grouped: search / social / other site / direct,
 * - `kind: goal`     views of a page the owner named as a goal (setting `goals`),
 * - `kind: country`  views by two-letter country code, only when the host sends one.
 * Days are UTC. At most MAX_PAGES pages and MAX_REFERRERS sites are kept per day; the rest is counted under
 * "(other pages)" / "(other sites)", so a flood of made-up addresses cannot fill the database.
 * Old days are removed every hour (setting `keep_days`, default 90).
 */

const { URL } = require('url');

const MODEL = 'count';
const MAX_PAGES = 500;
const MAX_REFERRERS = 200;
const MAX_ITEM = 300;
const OTHER_PAGES = '(other pages)';
const OTHER_SITES = '(other sites)';
const MAX_COUNTRIES = 300;
const OTHER_COUNTRIES = '(other countries)';
const REPORT_DAYS = 30;
const TOP = 50;
/** Host work per call stays well under the plugin's 1 s limit. */
const TIME_BUDGET_MS = 600;
const DELETE_PER_RUN = 100;

/** "2026-12-24" in UTC, `offset` days from today. @param {number} [offset] */
function dayKey(offset = 0) {
  return new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
}

/** "/blog/" -> "/blog"; too long or not a path -> null. @param {unknown} v */
function cleanPath(v) {
  const path = String(v ?? '');
  if (!path.startsWith('/') || /[\s<>"]/.test(path)) return null;
  const trimmed = path.length > 1 ? path.replace(/\/+$/, '') || '/' : path;
  return trimmed.length <= MAX_ITEM ? trimmed : null;
}

/** "WWW.Example.com" -> "example.com"; not a host -> null. @param {unknown} v */
function cleanHost(v) {
  const host = String(v ?? '').trim().toLowerCase().replace(/^www\./, '');
  return /^[a-z0-9.-]+(?::\d{1,5})?$/.test(host) && host.length <= 253 ? host : null;
}

/** The owner's "do not count" list. @param {unknown} v */
function hostList(v) {
  const out = new Set();
  for (const line of String(v ?? '').split(/[\n,]/)) {
    let entry = line.trim();
    // Accept a full address too ("https://example.com/").
    try {
      if (/^https?:\/\//i.test(entry)) entry = new URL(entry).host;
    } catch {
      /* keep as typed */
    }
    const host = cleanHost(entry);
    if (host) out.add(host);
    if (out.size >= 100) break;
  }
  return out;
}

/** Days to keep, 7 to 730, default 90. @param {unknown} v */
function keepDays(v) {
  const n = Math.floor(Number(v));
  if (v === null || v === undefined || String(v).trim() === '' || !Number.isFinite(n)) return 90;
  return Math.min(730, Math.max(7, n));
}

/** Search engines at one address (subdomains included: cn.bing.com, html.duckduckgo.com). */
/** A two-letter country code as Mayo sends it, or null. @param {unknown} v */
function cleanCountry(v) {
  const code = String(v ?? '').trim().toUpperCase();
  return /^[A-Z]{2}$/.test(code) && code !== 'XX' && code !== 'T1' ? code : null;
}

const SEARCH_DOMAINS = ['bing.com', 'duckduckgo.com', 'ecosia.org', 'brave.com', 'baidu.com', 'startpage.com', 'qwant.com'];
/**
 * Search engines with a country address each (google.co.uk, google.de, yahoo.co.uk,
 * yandex.com.tr): the brand must be the registered name, so the ending is only
 * `.com`, `.cat`, a two-letter country ending, or a known two-part country ending.
 * A lookalike such as google.com.example.org, google.evil.com or evilgoogle.com
 * does not match and stays another site.
 */
const SEARCH_BRAND_HOST =
  /^(?:[a-z0-9-]+\.)*(?:google|yahoo|yandex)\.(?:com|cat|[a-z]{2}|co\.(?:uk|jp|in|nz|za|kr|il|id|th|ke|ug|tz|ve)|com\.(?:au|br|mx|ar|co|pe|sg|hk|tw|tr|kh|my|ph|vn|pk|bd|np|eg|ng|ua|do|gt|uy|py|bo|ec))$/;
/** Social sites at one address (subdomains included: m.facebook.com, old.reddit.com). */
const SOCIAL_DOMAINS = ['facebook.com', 'instagram.com', 'twitter.com', 'x.com', 'linkedin.com', 'youtube.com', 'youtu.be', 'tiktok.com', 'reddit.com', 'whatsapp.com', 'telegram.org', 't.me', 'threads.net'];
/**
 * Pinterest has a country address each (pinterest.co.uk, pinterest.de): the
 * brand must be the registered name, as with search engines above, so a
 * lookalike such as pinterest.evil.com stays another site.
 */
const SOCIAL_BRAND_HOST =
  /^(?:[a-z0-9-]+\.)*pinterest\.(?:com|cat|[a-z]{2}|co\.(?:uk|jp|in|nz|za|kr|il|id|th|ke|ug|tz|ve)|com\.(?:au|br|mx|ar|co|pe|sg|hk|tw|tr|kh|my|ph|vn|pk|bd|np|eg|ng|ua|do|gt|uy|py|bo|ec))$/;

/** Group a linking host: search engine, social site, another site, or direct (no link). @param {string | null} host */
function sourceOf(host) {
  if (!host) return 'direct';
  const name = host.replace(/:\d+$/, '').replace(/\.$/, '');
  if (SEARCH_BRAND_HOST.test(name) || SEARCH_DOMAINS.some((d) => name === d || name.endsWith(`.${d}`))) return 'search';
  if (SOCIAL_BRAND_HOST.test(name) || SOCIAL_DOMAINS.some((d) => name === d || name.endsWith(`.${d}`))) return 'social';
  return 'other site';
}

/** Owner goals, one per line: `Label = /path-prefix`. At most 20. @param {unknown} v */
function goalList(v) {
  const out = [];
  for (const line of String(v ?? '').split('\n')) {
    const m = /^([^=]{1,60})=(\/[A-Za-z0-9\-._~/]{0,200})$/.exec(line.trim());
    if (!m) continue;
    const label = m[1].trim();
    const prefix = m[2].length > 1 ? m[2].replace(/\/+$/, '') : m[2];
    if (label && !out.some((g) => g.label === label)) out.push({ label, prefix });
    if (out.length >= 20) break;
  }
  return out;
}

/** One CSV cell, formula-safe. @param {unknown} v */
function csvCell(v) {
  const text = String(v ?? '');
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** @type {import('mayocms/plugin').MayoPlugin} */
module.exports = {
  register(ctx) {
    /** @param {string} day @param {string} kind @param {string} item */
    const find = async (day, kind, item) => (await ctx.models.list(MODEL, { where: { day, kind, item }, limit: 1 })).items[0] ?? null;
    /** @param {string} day @param {string} kind */
    const countOf = async (day, kind) => (await ctx.models.list(MODEL, { where: { day, kind }, limit: 1 })).total;

    /** Adds one view; a new page or site past the daily limit is counted under `other`. @param {string} day @param {string} kind @param {string} item @param {number} max @param {string} other */
    const bump = async (day, kind, item, max, other) => {
      let row = await find(day, kind, item);
      if (!row && max > 0 && (await countOf(day, kind)) >= max) {
        item = other;
        row = await find(day, kind, item);
      }
      if (row) await ctx.models.update(MODEL, String(row.id), { views: Number(row.views ?? 0) + 1 });
      else await ctx.models.create(MODEL, { day, kind, item, views: 1 });
    };

    // Views are written one after another, so two views at the same moment never overwrite each other's count.
    /** @type {Promise<unknown>} */
    let queue = Promise.resolve();

    ctx.hooks.on('page_view', async (/** @type {{ path?: unknown, referrerHost?: unknown, country?: unknown }} */ view) => {
      const path = cleanPath(view?.path);
      if (!path) return;
      const referrer = cleanHost(view?.referrerHost);
      const country = cleanCountry(view?.country);
      const ignored = referrer ? hostList(await ctx.options.get('ignore_hosts')) : new Set();
      const goals = goalList(await ctx.options.get('goals'));
      const day = dayKey();
      const work = queue.then(async () => {
        await bump(day, 'total', 'all', 0, '');
        await bump(day, 'page', path, MAX_PAGES, OTHER_PAGES);
        if (referrer && !ignored.has(referrer)) await bump(day, 'referrer', referrer, MAX_REFERRERS, OTHER_SITES);
        await bump(day, 'source', sourceOf(referrer && !ignored.has(referrer) ? referrer : null), 0, '');
        if (country) await bump(day, 'country', country, MAX_COUNTRIES, OTHER_COUNTRIES);
        for (const goal of goals) {
          if (path === goal.prefix || path.startsWith(`${goal.prefix}/`)) await bump(day, 'goal', goal.label, 0, '');
        }
      });
      queue = work.catch(() => {});
      await work;
    });

    // Remove days older than the owner's limit, a batch per hour.
    ctx.schedules.every('cleanup', '1h', async () => {
      const before = dayKey(-keepDays(await ctx.options.get('keep_days')) + 1);
      const started = Date.now();
      const old = await ctx.models.list(MODEL, { where: { 'day.lt': before }, limit: DELETE_PER_RUN });
      for (const row of old.items) {
        if (Date.now() - started > TIME_BUDGET_MS) break;
        await ctx.models.delete(MODEL, String(row.id));
      }
    });

    // ---- Admin routes (settings:manage) -------------------------------------------------------------
    const r = ctx.createRouter();
    const ADMIN = { auth: 'settings:manage' };

    /** Day totals from `from` (inclusive), oldest first. @param {string} from */
    const totals = async (from) => {
      const found = await ctx.models.list(MODEL, { where: { kind: 'total', 'day.gte': from }, sort: 'day', limit: 100 });
      return found.items.map((/** @type {Record<string, unknown>} */ row) => ({ day: String(row.day), views: Number(row.views ?? 0) }));
    };

    /** The most viewed pages or sites over the report days. @param {'page' | 'referrer' | 'source' | 'goal' | 'country'} kind */
    const top = async (kind) => {
      const from = dayKey(-(REPORT_DAYS - 1));
      const started = Date.now();
      /** @type {Map<string, number>} */
      const sums = new Map();
      for (let page = 1; page <= 10 && Date.now() - started < TIME_BUDGET_MS; page++) {
        const found = await ctx.models.list(MODEL, { where: { kind, 'day.gte': from }, sort: '-views', limit: 100, page });
        for (const row of found.items) sums.set(String(row.item ?? ''), (sums.get(String(row.item ?? '')) ?? 0) + Number(row.views ?? 0));
        if (page * 100 >= found.total) break;
      }
      return [...sums]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, TOP)
        .map(([item, views]) => ({ id: item, item, views }));
    };

    r.get('/stats', async (_req, res) => {
      const days = await totals(dayKey(-(REPORT_DAYS - 1)));
      /** @param {number} n */
      const lastDays = (n) => days.filter((d) => d.day >= dayKey(-(n - 1))).reduce((sum, d) => sum + d.views, 0);
      res.json([
        { label: 'Today', value: lastDays(1) },
        { label: 'Last 7 days', value: lastDays(7) },
        { label: `Last ${REPORT_DAYS} days`, value: lastDays(REPORT_DAYS) },
      ]);
    }, ADMIN);

    r.get('/days', async (_req, res) => {
      res.json(await totals(dayKey(-(REPORT_DAYS - 1))));
    }, ADMIN);

    r.get('/top-pages', async (_req, res) => {
      res.json(await top('page'));
    }, ADMIN);

    r.get('/top-referrers', async (_req, res) => {
      res.json(await top('referrer'));
    }, ADMIN);

    r.get('/sources', async (_req, res) => {
      res.json(await top('source'));
    }, ADMIN);

    r.get('/goals', async (_req, res) => {
      res.json(await top('goal'));
    }, ADMIN);

    r.get('/countries', async (_req, res) => {
      res.json(await top('country'));
    }, ADMIN);

    // The chart's numbers as a table too (same data, readable without a chart).
    r.get('/series', async (_req, res) => {
      const days = await totals(dayKey(-(REPORT_DAYS - 1)));
      res.json(days.map((d) => ({ id: d.day, day: d.day, views: d.views })));
    }, ADMIN);

    // CSV download: day totals, then top pages, sources and goals. Formula-safe cells.
    r.get('/export.csv', async (_req, res) => {
      const days = await totals(dayKey(-(REPORT_DAYS - 1)));
      const lines = [['day', 'views'], ...days.map((d) => [d.day, d.views])];
      for (const [kind, label] of [['page', 'page'], ['source', 'source'], ['goal', 'goal'], ['country', 'country'], ['referrer', 'linked from']]) {
        lines.push([], [label, 'views'], ...(await top(/** @type {'page' | 'source' | 'goal' | 'country' | 'referrer'} */ (kind))).map((row) => [row.item, row.views]));
      }
      res.file('page-counts.csv', `${lines.map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`);
    }, ADMIN);

    ctx.mountApiRouter('/', r);
  },
};
