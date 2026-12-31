/**
 * Find & replace plain text across content (Tools). Preview by default; only
 * `apply: true` writes. Titles, excerpts, SEO fields and block text values
 * are searched — never URLs, ids, slugs or other machine values inside
 * blocks, and never trashed items. The search text itself is not audited.
 */
import { eq, ne } from 'drizzle-orm';
import { schemaFor, type MayoDB } from '../../db/client.js';
import { execAll, execRun } from '../../db/async-adapter.js';

export interface FindReplaceOptions {
  find: string;
  replace: string;
  apply: boolean;
  caseSensitive?: boolean;
  wholeWord?: boolean;
}

export interface FindReplaceResult {
  applied: boolean;
  replacements: number;
  scanned: number;
  truncated: boolean;
  posts: Array<{ id: string; title: string; slug: string; postTypeSlug: string; count: number }>;
}

/** Block keys whose values are addresses/ids/settings, never prose. */
const SKIP_KEYS = new Set([
  'type', 'id', 'url', 'href', 'src', 'poster', 'embedUrl', 'videoUrl', 'audioUrl',
  'slug', 'anchor', 'icon', 'color', 'backgroundColor', 'textColor', 'className',
  'style', 'language', 'format', 'provider', 'refId', 'mediaId', 'imageId',
  'featuredImageId', 'parentId', 'locale', 'align', 'level', 'width', 'height',
]);

function buildPattern(opts: FindReplaceOptions): RegExp {
  const escaped = opts.find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const body = opts.wholeWord ? `(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])` : escaped;
  return new RegExp(body, opts.caseSensitive === false ? 'giu' : 'gu');
}

function replaceInText(text: string, pattern: RegExp, replace: string): { text: string; count: number } {
  let count = 0;
  const next = text.replace(pattern, () => {
    count += 1;
    return replace;
  });
  return { text: next, count };
}

/** Walks parsed blocks in place; returns how many replacements were made. */
function replaceInBlocks(node: unknown, pattern: RegExp, replace: string): number {
  if (Array.isArray(node)) return node.reduce((n, item) => n + replaceInBlocks(item, pattern, replace), 0);
  if (!node || typeof node !== 'object') return 0;
  let count = 0;
  const record = node as Record<string, unknown>;
  for (const [key, value] of Object.entries(record)) {
    if (SKIP_KEYS.has(key)) continue;
    if (typeof value === 'string') {
      const done = replaceInText(value, pattern, replace);
      if (done.count > 0) {
        record[key] = done.text;
        count += done.count;
      }
    } else {
      count += replaceInBlocks(value, pattern, replace);
    }
  }
  return count;
}

const MAX_LISTED = 200;

export async function findReplaceInContent(db: MayoDB, opts: FindReplaceOptions): Promise<FindReplaceResult> {
  const { posts } = schemaFor(db);
  const pattern = buildPattern(opts);
  const rows = await execAll(
    db
      .select({
        id: posts.id, title: posts.title, slug: posts.slug, postTypeSlug: posts.postTypeSlug,
        excerpt: posts.excerpt, seoTitle: posts.seoTitle, seoDescription: posts.seoDescription,
        contentBlocks: posts.contentBlocks,
      })
      .from(posts)
      .where(ne(posts.status, 'trash'))
  );
  const hits: FindReplaceResult['posts'] = [];
  let replacements = 0;
  for (const row of rows) {
    let count = 0;
    const values: Record<string, string> = {};
    for (const field of ['title', 'excerpt', 'seoTitle', 'seoDescription'] as const) {
      const current = row[field];
      if (!current) continue;
      const done = replaceInText(current, pattern, opts.replace);
      if (done.count > 0) {
        values[field] = done.text;
        count += done.count;
      }
    }
    let blocks: unknown;
    try {
      blocks = JSON.parse(row.contentBlocks);
    } catch {
      blocks = null;
    }
    if (blocks !== null) {
      const blockCount = replaceInBlocks(blocks, pattern, opts.replace);
      if (blockCount > 0) {
        values.contentBlocks = JSON.stringify(blocks);
        count += blockCount;
      }
    }
    if (count === 0) continue;
    replacements += count;
    if (hits.length < MAX_LISTED) {
      hits.push({ id: row.id, title: values.title ?? row.title, slug: row.slug, postTypeSlug: row.postTypeSlug, count });
    }
    if (opts.apply) {
      await execRun(db.update(posts).set({ ...values, updatedAt: new Date().toISOString() }).where(eq(posts.id, row.id)));
    }
  }
  return {
    applied: opts.apply,
    replacements,
    scanned: rows.length,
    truncated: replacements > 0 && hits.length >= MAX_LISTED,
    posts: hits,
  };
}
