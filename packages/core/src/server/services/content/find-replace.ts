/**
 * Find & replace plain text across content (Tools). Preview by default; only
 * `apply: true` writes. Titles, excerpts, SEO fields and block text values
 * are searched — never URLs, ids, slugs or other machine values inside
 * blocks, and never trashed items. The search text itself is not audited.
 */
import type Database from 'better-sqlite3';
import { eq, ne } from 'drizzle-orm';
import { schemaFor, type MayoDB } from '../../db/client.js';
import { execAll, execRun, execTransaction } from '../../db/async-adapter.js';
import { archivePostRevision } from './revision-service.js';
import { syncPostToFts } from './search-service.js';

export interface FindReplaceOptions {
  find: string;
  replace: string;
  apply: boolean;
  caseSensitive?: boolean;
  wholeWord?: boolean;
}

/** Who applies it (the author of the kept revisions) and the search index to update (SQLite only). */
export interface FindReplaceContext {
  actorId: string;
  sqlite?: Database.Database | null;
}

export interface FindReplaceResult {
  applied: boolean;
  replacements: number;
  scanned: number;
  truncated: boolean;
  posts: Array<{ id: string; title: string; slug: string; postTypeSlug: string; count: number }>;
}

/**
 * Block fields that hold words people read. Everything else (addresses, slugs, variants, CSS, editor
 * settings) stays as it is: changing "info" or "center" there would break the block.
 */
const TEXT_KEYS = new Set(['text', 'title', 'subtitle', 'label', 'ctaLabel', 'beforeLabel', 'afterLabel', 'alt', 'caption', 'summary', 'note', 'items']);
/** Fields that hold HTML (visual designs): only the words between the tags change. */
const HTML_KEYS = new Set(['html', 'content']);
/** Parts of a visual design that are never prose, whatever their fields are called. */
const SKIP_KEYS = new Set(['css', 'style', 'styles', 'assets', 'classes', 'selectors']);
/** A comment, a whole style/script element, or one tag. */
const NOT_PROSE = /(<!--[\s\S]*?-->|<(?:style|script)\b[\s\S]*?<\/(?:style|script)\s*>|<[^>]*>)/i;
const escapeText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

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
function replaceInBlocks(node: unknown, opts: FindReplaceOptions): number {
  const pattern = buildPattern(opts);
  const htmlPattern = buildPattern({ ...opts, find: escapeText(opts.find) });
  const inText = (value: string) => replaceInText(value, pattern, opts.replace);
  const inHtml = (value: string) => {
    let count = 0;
    const text = value
      .split(NOT_PROSE)
      .map((part, i) => {
        if (i % 2 === 1) return part; // a tag
        const done = replaceInText(part, htmlPattern, escapeText(opts.replace));
        count += done.count;
        return done.text;
      })
      .join('');
    return { text, count };
  };
  const walk = (value: unknown, key: string): { value: unknown; count: number } => {
    if (typeof value === 'string') {
      const done = TEXT_KEYS.has(key) ? inText(value) : HTML_KEYS.has(key) ? inHtml(value) : { text: value, count: 0 };
      return { value: done.text, count: done.count };
    }
    if (!value || typeof value !== 'object') return { value, count: 0 };
    let count = 0;
    const record = value as Record<string, unknown>;
    for (const [name, child] of Object.entries(record)) {
      if (!Array.isArray(value) && SKIP_KEYS.has(name)) continue;
      // A list of plain strings (columns) belongs to the field that holds it.
      const done = walk(child, Array.isArray(value) ? key : name);
      if (done.count > 0) record[name] = done.value;
      count += done.count;
    }
    return { value, count };
  };
  return walk(node, '').count;
}

const MAX_LISTED = 200;

export async function findReplaceInContent(db: MayoDB, opts: FindReplaceOptions, ctx: FindReplaceContext): Promise<FindReplaceResult> {
  const { posts } = schemaFor(db);
  const pattern = buildPattern(opts);
  const rows = await execAll(
    db
      .select({
        id: posts.id, title: posts.title, slug: posts.slug, postTypeSlug: posts.postTypeSlug,
        excerpt: posts.excerpt, seoTitle: posts.seoTitle, seoDescription: posts.seoDescription,
        contentBlocks: posts.contentBlocks, status: posts.status, visibility: posts.visibility,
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
      const blockCount = replaceInBlocks(blocks, opts);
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
      // The version before the change is kept as a revision, so every item can be put back.
      await execTransaction(db, async (tx) => {
        await archivePostRevision(tx as unknown as MayoDB, { postId: row.id, authorId: ctx.actorId, title: row.title, contentBlocksJson: row.contentBlocks });
        await execRun(tx.update(posts).set({ ...values, updatedAt: new Date().toISOString() }).where(eq(posts.id, row.id)));
      });
      if (ctx.sqlite) syncPostToFts(ctx.sqlite, { ...row, ...values });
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
