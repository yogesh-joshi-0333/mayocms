/**
 * @module services/content/link-checker.ts
 * @description Weekly outside-link check and "replace a link everywhere" for post content.
 * Outside links are only requested after the address was checked to be public (private,
 * loopback and link-local addresses are never contacted), one at a time with a pause between
 * requests, HEAD first and GET when the server refuses HEAD. The last report is kept in
 * site_settings (no extra table).
 */

import { and, eq, ne } from 'drizzle-orm';
import type { MayoDB } from '../../db/client.js';
import { execAll, execGet, execRun } from '../../db/async-adapter.js';
import { backgroundJobs, posts, siteSettings } from '../../db/schema.js';
import { getEnvConfig } from '../../config/env.js';
import { pinnedRequest, resolvePublicAddress } from '../plugins/plugin-http.js';
import { collectInternalHrefs } from '../ai/mcp-analysis.js';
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

export interface LinkReport {
  checkedAt: string;
  checked: number;
  truncated: boolean;
  broken: LinkResult[];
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
  return url;
}

export async function checkOneLink(url: URL, probe: ProbeFn = defaultProbe): Promise<Pick<LinkResult, 'status' | 'httpStatus' | 'detail'>> {
  let current = url;
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      let r = await probe(current, 'HEAD');
      if (r.status === 405 || r.status === 403 || r.status === 501 || r.status === 400) r = await probe(current, 'GET');
      if (r.status >= 300 && r.status < 400 && r.location) {
        const next = new URL(r.location, current);
        if (next.protocol !== 'http:' && next.protocol !== 'https:') return { status: 'broken', httpStatus: r.status, detail: 'redirects to an unsupported address' };
        current = next;
        continue;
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
  const entries = [...byUrl.values()];
  const truncated = entries.length > maxLinks;
  const todo = entries.slice(0, maxLinks);
  const broken: LinkResult[] = [];
  for (let i = 0; i < todo.length; i++) {
    const e = todo[i]!;
    const r = await checkOneLink(e.url, opts.probe);
    if (r.status !== 'ok') broken.push({ url: e.url.toString(), ...r, posts: e.posts });
    if (delayMs > 0 && i < todo.length - 1) await new Promise((res) => setTimeout(res, delayMs));
  }
  const report: LinkReport = { checkedAt: new Date().toISOString(), checked: todo.length, truncated, broken };
  await setSetting(db, LINK_REPORT_KEY, JSON.stringify(report));
  return report;
}

export async function getLinkReport(db: MayoDB): Promise<LinkReport | null> {
  const row = await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, LINK_REPORT_KEY)));
  if (!row) return null;
  try {
    return JSON.parse(row.value) as LinkReport;
  } catch {
    return null;
  }
}

/** Rewrites every link whose href equals `from`; returns the number of links changed. */
function replaceHrefs(node: unknown, from: string, to: string): number {
  // Iterative: stored blocks nested far beyond the validator cap must not overflow.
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
      if (key && attrs[key] === from) {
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
    if (!p.contentBlocks.includes(JSON.stringify(from).slice(1, -1))) continue;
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

const LINK_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;

export async function scheduleNextLinkCheck(db: MayoDB, runAtMs: number = Date.now() + LINK_INTERVAL_MS): Promise<void> {
  const pending = await execGet(
    db.select({ id: backgroundJobs.id }).from(backgroundJobs).where(and(eq(backgroundJobs.type, 'links:check'), eq(backgroundJobs.status, 'pending')))
  );
  if (pending) return;
  await enqueueJob(db, { type: 'links:check', runAt: new Date(runAtMs).toISOString() });
}
