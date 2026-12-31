/**
 * @module services/content/link-checker.ts
 * @description Weekly outside-link check and "replace a link everywhere" for post content.
 * Outside links are only requested after the address was checked to be public (private,
 * loopback and link-local addresses are never contacted), one at a time with a pause between
 * requests, HEAD first and GET when the server refuses HEAD. The last report is kept in
 * site_settings (no extra table); findings stay listed until the address is checked again
 * or leaves the content, so a capped run never drops older broken links.
 */

import { and, eq, inArray, ne } from 'drizzle-orm';
import type { MayoDB } from '../../db/client.js';
import { execAll, execGet, execRun } from '../../db/async-adapter.js';
import { backgroundJobs, posts, siteSettings } from '../../db/schema.js';
import { getEnvConfig } from '../../config/env.js';
import { isPrivateOrReservedIp, pinnedRequest, resolvePublicAddress } from '../plugins/plugin-http.js';
import { collectInternalHrefs, runBrokenInternalLinks } from '../ai/mcp-analysis.js';
import { enqueueJob } from '../jobs/job-queue.js';
import { setSetting } from '../system/first-steps.js';

export const LINK_REPORT_KEY = 'link_check_report';
export const MAX_LINKS_PER_RUN = 300;
const MAX_REDIRECTS = 3;

export type LinkStatus = 'ok' | 'broken' | 'blocked' | 'error';

export interface LinkResult {
  url: string;
  status: LinkStatus;
  httpStatus?: number;
  detail?: string;
  posts: Array<{ id: string; title: string }>;
}

export interface InternalLinkResult {
  postId: string;
  title: string;
  slug: string;
  href: string;
}

export interface LinkReport {
  checkedAt: string;
  checked: number;
  /** Outside addresses found in total; `checked` may be smaller (one run is capped). */
  total: number;
  truncated: boolean;
  /** Where the next capped run starts, so every address is reached over successive runs. */
  nextOffset: number;
  broken: LinkResult[];
  internal: { count: number; items: InternalLinkResult[]; scannedPosts: number; truncated: boolean };
}

/** Returns one status for a URL; injectable so tests never touch the network. */
export type ProbeFn = (url: URL, method: 'HEAD' | 'GET') => Promise<{ status: number; location?: string }>;

const defaultProbe: ProbeFn = async (url, method) => {
  const pinned = await resolvePublicAddress(url.hostname);
  const resp = await pinnedRequest(url, pinned, {
    method,
    headers: { 'user-agent': 'MayoLinkCheck/1.0', accept: '*/*' },
    timeoutMs: 8000,
    deadlineMs: 15000,
    maxBytes: 4096,
    truncate: true,
  });
  const loc = resp.headers.location;
  return { status: resp.status, location: Array.isArray(loc) ? loc[0] : loc };
};

function siteOrigin(): string | null {
  try {
    return new URL(getEnvConfig().SITE_URL).origin;
  } catch {
    return null;
  }
}

/** Only absolute http(s) links to other sites are checked here; inside links use runBrokenInternalLinks. */
export function externalUrl(raw: string, origin: string | null = siteOrigin()): URL | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (origin && url.origin === origin) return null;
  url.hash = '';
  url.username = '';
  url.password = '';
  return url;
}

/** True for addresses that must never be requested: private/reserved IP literals and localhost names. */
export function isNeverRequestHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  return host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || isPrivateOrReservedIp(host);
}

const TRANSIENT_STATUSES = new Set([408, 425, 429]);

export async function checkOneLink(url: URL, probe: ProbeFn = defaultProbe): Promise<Pick<LinkResult, 'status' | 'httpStatus' | 'detail'>> {
  let current = url;
  const visited = new Set<string>();
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      if (isNeverRequestHost(current.hostname)) {
        return { status: 'blocked', detail: 'points to a private address; not requested' };
      }
      const key = current.toString();
      if (visited.has(key)) return { status: 'broken', detail: 'redirect loop' };
      visited.add(key);
      let r = await probe(current, 'HEAD');
      if (r.status === 405 || r.status === 403 || r.status === 501 || r.status === 400) r = await probe(current, 'GET');
      if (r.status >= 300 && r.status < 400 && r.location) {
        const next = new URL(r.location, current);
        if (next.protocol !== 'http:' && next.protocol !== 'https:') return { status: 'broken', httpStatus: r.status, detail: 'redirects to an unsupported address' };
        next.username = '';
        next.password = '';
        next.hash = '';
        current = next;
        continue;
      }
      // A busy or failing server says nothing about whether the page exists; report it as
      // temporary so the owner does not delete a good link.
      if (TRANSIENT_STATUSES.has(r.status) || r.status >= 500) {
        return { status: 'error', httpStatus: r.status, detail: 'the other site answered with a temporary error; checked again next time' };
      }
      if (r.status >= 400) return { status: 'broken', httpStatus: r.status };
      return { status: 'ok', httpStatus: r.status };
    }
    return { status: 'broken', detail: 'too many redirects' };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/^SSRF blocked/.test(msg)) return { status: 'blocked', detail: 'points to a private address; not requested' };
    return { status: 'error', detail: msg.slice(0, 200) };
  }
}

/** A replacement address may be an http(s) address without credentials, a site path, mailto: or tel:. */
export function isSafeReplaceTarget(to: string): boolean {
  if (!to || to !== to.trim() || /[\s\\<>"']/.test(to) || /[\u0000-\u001f\u007f]/.test(to)) return false;
  if (to.startsWith('/')) return !to.startsWith('//');
  if (/^(mailto|tel):/i.test(to)) return to.length > to.indexOf(':') + 1;
  try {
    const url = new URL(to);
    return (url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password;
  } catch {
    return false;
  }
}

export interface RunLinkCheckOptions {
  probe?: ProbeFn;
  /** Pause between requests so a site is never hammered. */
  delayMs?: number;
  maxLinks?: number;
}

export async function runExternalLinkCheck(db: MayoDB, opts: RunLinkCheckOptions = {}): Promise<LinkReport> {
  const maxLinks = opts.maxLinks ?? MAX_LINKS_PER_RUN;
  const delayMs = opts.delayMs ?? 1000;
  const rows = await execAll(
    db.select({ id: posts.id, title: posts.title, contentBlocks: posts.contentBlocks }).from(posts).where(ne(posts.status, 'trash'))
  );
  const origin = siteOrigin();
  const byUrl = new Map<string, { url: URL; posts: Array<{ id: string; title: string }> }>();
  for (const p of rows) {
    let blocks: unknown;
    try {
      blocks = JSON.parse(p.contentBlocks);
    } catch {
      continue;
    }
    const hrefs: string[] = [];
    collectInternalHrefs(blocks, hrefs);
    for (const h of hrefs) {
      const u = externalUrl(h, origin);
      if (!u) continue;
      const key = u.toString();
      const entry = byUrl.get(key) ?? { url: u, posts: [] };
      if (!entry.posts.some((x) => x.id === p.id)) entry.posts.push({ id: p.id, title: p.title });
      byUrl.set(key, entry);
    }
  }
  const entries = [...byUrl.values()].sort((a, b) => a.url.toString().localeCompare(b.url.toString()));
  const total = entries.length;
  const truncated = total > maxLinks;
  // Rotate the starting point between capped runs so addresses past the cap are reached too.
  const previous = await getLinkReport(db);
  const start = truncated && previous ? previous.nextOffset % total : 0;
  const todo = truncated ? [...entries.slice(start), ...entries.slice(0, start)].slice(0, maxLinks) : entries;
  const nextOffset = truncated ? (start + todo.length) % total : 0;
  // Findings from earlier runs stay listed until the address is checked again
  // or leaves the content: a capped run must not make old broken links vanish
  // just because rotation did not reach them this time. Keys are normalised
  // the same way checked addresses are, so stored spellings with credentials
  // or a fragment still match (and are never stored back).
  const previousByUrl = new Map<string, LinkResult>();
  for (const b of previous?.broken ?? []) {
    const key = externalUrl(b.url, origin)?.toString() ?? b.url;
    if (!previousByUrl.has(key)) previousByUrl.set(key, b);
  }
  const checkedUrls = new Set(todo.map((e) => e.url.toString()));
  const brokenByUrl = new Map<string, LinkResult>();
  for (const [key, b] of previousByUrl) {
    if (b.status === 'ok' || checkedUrls.has(key)) continue;
    const entry = byUrl.get(key);
    if (!entry) continue;
    brokenByUrl.set(key, { ...b, url: key, posts: entry.posts });
  }
  for (let i = 0; i < todo.length; i++) {
    const e = todo[i]!;
    const key = e.url.toString();
    const r = await checkOneLink(e.url, opts.probe);
    const before = previousByUrl.get(key);
    if (r.status === 'error' && before && before.status !== 'error' && before.status !== 'ok') {
      // A temporary failure says nothing about whether the page exists, so the
      // last definite verdict stands until a recheck actually answers.
      brokenByUrl.set(key, {
        ...before,
        url: key,
        detail: `still listed from the last check; the latest check hit a temporary error${r.httpStatus ? ` (HTTP ${r.httpStatus})` : ''} and will be checked again`,
        posts: e.posts,
      });
    } else if (r.status !== 'ok') {
      brokenByUrl.set(key, { url: key, ...r, posts: e.posts });
    }
    if (delayMs > 0 && i < todo.length - 1) await new Promise((res) => setTimeout(res, delayMs));
  }
  const broken = [...brokenByUrl.values()].sort((a, b) => a.url.localeCompare(b.url));
  const internalRaw = await runBrokenInternalLinks(db);
  const report: LinkReport = {
    checkedAt: new Date().toISOString(),
    checked: todo.length,
    total,
    truncated,
    nextOffset,
    broken,
    internal: {
      count: internalRaw.count,
      items: internalRaw.items.slice(0, 200),
      scannedPosts: internalRaw.scannedPosts,
      truncated: internalRaw.truncated,
    },
  };
  await setSetting(db, LINK_REPORT_KEY, JSON.stringify(report));
  return report;
}

const LINK_STATUSES = new Set(['ok', 'broken', 'blocked', 'error']);

/** Reads the stored report, filling fields older reports lack; a malformed report reads as none. */
export async function getLinkReport(db: MayoDB): Promise<LinkReport | null> {
  const row = await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, LINK_REPORT_KEY)));
  if (!row) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(row.value);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.checkedAt !== 'string' || !Array.isArray(r.broken)) return null;
  const broken: LinkResult[] = [];
  // Retained findings can add up past one capped run, so allow well over the
  // per-run cap; the bound only guards against a malformed stored report.
  for (const item of r.broken.slice(0, 10000)) {
    if (!item || typeof item !== 'object') continue;
    const b = item as Record<string, unknown>;
    if (typeof b.url !== 'string' || typeof b.status !== 'string' || !LINK_STATUSES.has(b.status)) continue;
    const posts = Array.isArray(b.posts)
      ? b.posts.filter((x): x is { id: string; title: string } => !!x && typeof x === 'object' && typeof (x as { id?: unknown }).id === 'string' && typeof (x as { title?: unknown }).title === 'string').slice(0, 50)
      : [];
    broken.push({
      url: b.url,
      status: b.status as LinkStatus,
      ...(typeof b.httpStatus === 'number' ? { httpStatus: b.httpStatus } : {}),
      ...(typeof b.detail === 'string' ? { detail: b.detail.slice(0, 300) } : {}),
      posts,
    });
  }
  const checked = typeof r.checked === 'number' && r.checked >= 0 ? r.checked : broken.length;
  const internalRaw = r.internal && typeof r.internal === 'object' ? (r.internal as Record<string, unknown>) : null;
  const internalItems: InternalLinkResult[] = Array.isArray(internalRaw?.items)
    ? internalRaw.items
        .filter((x): x is InternalLinkResult => !!x && typeof x === 'object' && typeof (x as InternalLinkResult).href === 'string' && typeof (x as InternalLinkResult).postId === 'string')
        .slice(0, 200)
        .map((x) => ({ postId: x.postId, title: typeof x.title === 'string' ? x.title : '', slug: typeof x.slug === 'string' ? x.slug : '', href: x.href }))
    : [];
  return {
    checkedAt: r.checkedAt,
    checked,
    total: typeof r.total === 'number' && r.total >= checked ? r.total : checked,
    truncated: r.truncated === true,
    nextOffset: typeof r.nextOffset === 'number' && r.nextOffset > 0 ? Math.floor(r.nextOffset) : 0,
    broken,
    internal: {
      count: typeof internalRaw?.count === 'number' ? internalRaw.count : internalItems.length,
      items: internalItems,
      scannedPosts: typeof internalRaw?.scannedPosts === 'number' ? internalRaw.scannedPosts : 0,
      truncated: internalRaw?.truncated === true,
    },
  };
}

/** Rewrites every link whose href equals `from`; returns the number of links changed. */
/** Same address, different spelling: fragment, credentials and a trailing slash do not matter. */
function linkKey(raw: string): string {
  try {
    const url = new URL(raw.trim());
    url.hash = '';
    url.username = '';
    url.password = '';
    url.pathname = url.pathname.replace(/\/+$/, '') || '/';
    return url.toString().replace(/\/$/, '');
  } catch {
    return raw.trim().split('#')[0]!.replace(/\/+$/, '');
  }
}

function replaceHrefs(node: unknown, from: string, to: string): number {
  // Iterative: stored blocks nested far beyond the validator cap must not overflow.
  const fromKey = linkKey(from);
  let n = 0;
  const stack: unknown[] = [node];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current || typeof current !== 'object') continue;
    if (Array.isArray(current)) {
      for (const child of current) stack.push(child);
      continue;
    }
    const rec = current as Record<string, unknown>;
    const attrs = rec.attrs && typeof rec.attrs === 'object' ? (rec.attrs as Record<string, unknown>) : null;
    if (attrs) {
      const key = rec.type === 'link' ? 'href' : rec.type === 'hero' ? 'ctaUrl' : rec.type === 'button' ? 'url' : null;
      if (key && typeof attrs[key] === 'string' && (attrs[key] === from || linkKey(attrs[key]) === fromKey)) {
        attrs[key] = to;
        n++;
      }
    }
    if (Array.isArray(rec.marks)) stack.push(rec.marks);
    if (Array.isArray(rec.content)) stack.push(rec.content);
  }
  return n;
}

export interface ReplaceResult {
  applied: boolean;
  links: number;
  posts: Array<{ id: string; title: string; slug: string; count: number }>;
}

/** Without `apply`, only lists the pages that would change (the preview shown before "replace everywhere"). */
export async function replaceLinkEverywhere(db: MayoDB, from: string, to: string, apply: boolean): Promise<ReplaceResult> {
  const rows = await execAll(
    db.select({ id: posts.id, title: posts.title, slug: posts.slug, contentBlocks: posts.contentBlocks }).from(posts).where(ne(posts.status, 'trash'))
  );
  const hits: ReplaceResult['posts'] = [];
  for (const p of rows) {
    let blocks: unknown;
    try {
      blocks = JSON.parse(p.contentBlocks);
    } catch {
      continue;
    }
    const count = replaceHrefs(blocks, from, to);
    if (count === 0) continue;
    hits.push({ id: p.id, title: p.title, slug: p.slug, count });
    if (apply) {
      await execRun(db.update(posts).set({ contentBlocks: JSON.stringify(blocks), updatedAt: new Date().toISOString() }).where(eq(posts.id, p.id)));
    }
  }
  return { applied: apply, links: hits.reduce((n, h) => n + h.count, 0), posts: hits };
}

/** Queues a check now unless one is already running or due; a future weekly job does not block. */
export async function enqueueLinkCheck(db: MayoDB, nowMs: number = Date.now()): Promise<boolean> {
  const rows = await execAll(
    db
      .select({ status: backgroundJobs.status, runAt: backgroundJobs.runAt })
      .from(backgroundJobs)
      .where(and(eq(backgroundJobs.type, 'links:check'), inArray(backgroundJobs.status, ['pending', 'running'])))
  );
  const dueSoon = rows.some((r) => r.status === 'running' || Date.parse(r.runAt) <= nowMs + 5 * 60 * 1000);
  if (dueSoon) return false;
  await enqueueJob(db, { type: 'links:check' });
  return true;
}


export const LINK_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;

export async function scheduleNextLinkCheck(db: MayoDB, runAtMs: number = Date.now() + LINK_INTERVAL_MS): Promise<void> {
  const pending = await execGet(
    db.select({ id: backgroundJobs.id }).from(backgroundJobs).where(and(eq(backgroundJobs.type, 'links:check'), eq(backgroundJobs.status, 'pending')))
  );
  if (pending) return;
  await enqueueJob(db, { type: 'links:check', uniqueKey: 'links:check', runAt: new Date(runAtMs).toISOString() });
}

