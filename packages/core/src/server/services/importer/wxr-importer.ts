/**
 * @module services/importer/wxr-importer.ts
 * @description WordPress WXR (1.0-1.2 XML) and mayo JSON Importer.
 * Imports categories, tags, posts, and pages safely inside transactions.
 */

import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { and, eq } from 'drizzle-orm';
import { schemaFor, type MayoDB } from '../../db/client.js';
import { execGet, execRun, execTransaction } from '../../db/async-adapter.js';
import type { posts as postsTable, terms as termsTable } from '../../db/schema.js';
import { publicRouteCache } from '../cache/route-cache.js';
import { createRedirect } from '../content/redirect-service.js';
import { syncPostToFts } from '../content/search-service.js';
import { parseGutenbergToTipTap } from './gutenberg-parser.js';

export interface ImportReport {
  importedTerms: number;
  importedPosts: number;
  importedPages: number;
  skipped: number;
  errors: Array<{ item: string; error: string }>;
  /** WordPress only: nothing was written, the counts say what an import would do. */
  preview?: boolean;
  /** Old addresses that now redirect to the imported post. */
  redirects?: number;
  /** Items whose address was already taken and got a new one. */
  renamed?: number;
  /** What was skipped, by WordPress type (attachments, menu items, custom types). */
  skippedTypes?: Record<string, number>;
}

export interface ImportOptions {
  preview?: boolean;
  /** Redirect each published item's old WordPress address to its new one, so links and rankings survive. */
  redirects?: boolean;
  /** The SQLite handle, when the site runs on SQLite: imported posts are added to the search index (scan B15). */
  sqlite?: Database.Database;
}

/** The path of an item's old address, or null for `?p=1` style links and the home page. */
function oldPath(link: string): string | null {
  try {
    const url = new URL(link);
    return url.pathname.length > 1 && !url.search ? url.pathname.replace(/\/+$/, '') : null;
  } catch {
    return null;
  }
}

const XML_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, ent: string) => {
    if (ent[0] === '#') {
      const code = ent[1] === 'x' || ent[1] === 'X' ? Number.parseInt(ent.slice(2), 16) : Number.parseInt(ent.slice(1), 10);
      return Number.isFinite(code) && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return XML_ENTITIES[ent] ?? whole;
  });
}

/** XML text content: CDATA sections verbatim (adjacent ones joined), entities decoded only outside them. */
function decodeXmlText(raw: string): string {
  let out = '';
  let last = 0;
  const re = /<!\[CDATA\[([\s\S]*?)\]\]>/g;
  for (let m = re.exec(raw); m; m = re.exec(raw)) {
    out += decodeEntities(raw.slice(last, m.index)) + m[1];
    last = re.lastIndex;
  }
  return out + decodeEntities(raw.slice(last));
}

/** Mayo post statuses that a WXR file may carry, by WordPress post_status. */
const WP_TO_MAYO_STATUS: Record<string, MayoStatus> = {
  publish: 'published',
  future: 'scheduled',
  pending: 'pending',
  private: 'private',
  draft: 'draft',
  trash: 'trash',
};
type MayoStatus = 'draft' | 'pending' | 'published' | 'private' | 'scheduled' | 'archived' | 'trash';
const MAYO_STATUSES = new Set<string>(['draft', 'pending', 'published', 'private', 'scheduled', 'archived', 'trash']);

function postMeta(itemXml: string, key: string): string {
  for (const block of itemXml.match(/<wp:postmeta>[\s\S]*?<\/wp:postmeta>/gi) ?? []) {
    if (extractTag(block, 'wp:meta_key') === key) return extractTag(block, 'wp:meta_value');
  }
  return '';
}

function extractTag(block: string, tagName: string): string {
  const escaped = tagName.replace(/:/g, '\\:');
  const re = new RegExp(`<${escaped}[^>]*>([\\s\\S]*?)<\\/${escaped}>`, 'i');
  const m = block.match(re);
  return m?.[1] ? decodeXmlText(m[1].trim()) : '';
}

function stripHtmlTags(html: string): string {
  return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

function slugify(input: string): string {
  return (
    input
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 120) || `imported-${Date.now()}`
  );
}

/**
 * Imports a WordPress WXR XML export file into mayo.
 */
export async function importWxrXml(
  db: MayoDB,
  xmlContent: string,
  actorUserId: string,
  options: ImportOptions = {}
): Promise<ImportReport> {
  if (!xmlContent.includes('<rss') || !xmlContent.includes('wordpress.org/export')) {
    throw new Error('Invalid WordPress WXR XML file (missing <rss> or WordPress export namespace).');
  }

  const { posts, postTerms, terms } = schemaFor(db);
  const report: ImportReport = {
    importedTerms: 0,
    importedPosts: 0,
    importedPages: 0,
    skipped: 0,
    errors: [],
    preview: Boolean(options.preview),
    redirects: 0,
    renamed: 0,
    skippedTypes: {},
  };

  const nowIso = new Date().toISOString();

  // Pass 1: Categories & Tags
  const catMatches = xmlContent.match(/<wp:category>[\s\S]*?<\/wp:category>/gi) ?? [];
  for (const catXml of catMatches) {
    const slug = extractTag(catXml, 'wp:category_nicename') || slugify(extractTag(catXml, 'wp:cat_name'));
    const name = extractTag(catXml, 'wp:cat_name') || slug;
    if (!slug) continue;

    const existing = await execGet(db
      .select({ id: terms.id })
      .from(terms)
      .where(and(eq(terms.taxonomySlug, 'category'), eq(terms.slug, slug))));

    if (!existing) {
      if (!options.preview) await execRun(db.insert(terms)
        .values({
          id: randomUUID(),
          taxonomySlug: 'category',
          name,
          slug,
          createdAt: nowIso,
        }));
      report.importedTerms += 1;
    }
  }

  const tagMatches = xmlContent.match(/<wp:tag>[\s\S]*?<\/wp:tag>/gi) ?? [];
  for (const tagXml of tagMatches) {
    const slug = extractTag(tagXml, 'wp:tag_slug') || slugify(extractTag(tagXml, 'wp:tag_name'));
    const name = extractTag(tagXml, 'wp:tag_name') || slug;
    if (!slug) continue;

    const existing = await execGet(db
      .select({ id: terms.id })
      .from(terms)
      .where(and(eq(terms.taxonomySlug, 'post_tag'), eq(terms.slug, slug))));

    if (!existing) {
      if (!options.preview) await execRun(db.insert(terms)
        .values({
          id: randomUUID(),
          taxonomySlug: 'post_tag',
          name,
          slug,
          createdAt: nowIso,
        }));
      report.importedTerms += 1;
    }
  }

  // Pass 2: Posts & Pages
  const itemMatches = xmlContent.match(/<item>[\s\S]*?<\/item>/gi) ?? [];
  for (const itemXml of itemMatches) {
    const title = extractTag(itemXml, 'title') || 'Untitled';
    try {
      const wpType = extractTag(itemXml, 'wp:post_type') || 'post';
      if (wpType !== 'post' && wpType !== 'page') {
        report.skipped += 1;
        report.skippedTypes![wpType] = (report.skippedTypes![wpType] ?? 0) + 1;
        continue;
      }

      const mayoStatus = postMeta(itemXml, '_mayo_status');
      const status: MayoStatus = MAYO_STATUSES.has(mayoStatus)
        ? (mayoStatus as MayoStatus)
        : WP_TO_MAYO_STATUS[extractTag(itemXml, 'wp:status')] ?? 'draft';
      const visibility = postMeta(itemXml, '_mayo_visibility') === 'members' ? 'members' : 'public';
      const postDate = Date.parse(extractTag(itemXml, 'wp:post_date'));
      const publishedAt =
        status === 'published' || status === 'scheduled'
          ? Number.isFinite(postDate) ? new Date(postDate).toISOString() : nowIso
          : null;

      let slug = extractTag(itemXml, 'wp:post_name') || slugify(title);
      const dup = await execGet(db
        .select({ id: posts.id })
        .from(posts)
        .where(and(eq(posts.postTypeSlug, wpType), eq(posts.slug, slug))));
      // An address this site already serves must keep showing what it shows now.
      const taken = dup ? (wpType === 'page' ? `/${slug}` : `/${wpType}/${slug}`) : null;
      if (dup) {
        slug = `${slug}-${Date.now().toString(36)}`;
        report.renamed! += 1;
      }

      const old = options.redirects && status === 'published' ? oldPath(extractTag(itemXml, 'link')) : null;
      const from = old === taken ? null : old;
      const to = wpType === 'page' ? `/${slug}` : `/${wpType}/${slug}`;
      if (options.preview) {
        if (from && from !== to) report.redirects! += 1;
        if (wpType === 'page') report.importedPages += 1;
        else report.importedPosts += 1;
        continue;
      }

      const rawHtml = extractTag(itemXml, 'content:encoded');
      const plainText = stripHtmlTags(rawHtml);
      const excerpt = extractTag(itemXml, 'excerpt:encoded') || plainText.slice(0, 160);
      const contentBlocks = parseGutenbergToTipTap(rawHtml);

      const postId = randomUUID();
      await execRun(db.insert(posts)
        .values({
          id: postId,
          postTypeSlug: wpType,
          title,
          slug,
          excerpt: excerpt || null,
          contentBlocks: JSON.stringify(contentBlocks),
          authorId: actorUserId,
          status,
          visibility,
          publishedAt,
          createdAt: nowIso,
          updatedAt: nowIso,
        }));
      if (options.sqlite) {
        syncPostToFts(options.sqlite, { id: postId, postTypeSlug: wpType, slug, title, excerpt: excerpt || null, contentBlocks: JSON.stringify(contentBlocks), status, visibility });
      }

      // Attach matching category/tag terms from <category domain="..." nicename="...">
      const termRefs = [...itemXml.matchAll(/<category\s+[^>]*domain="(category|post_tag)"[^>]*nicename="([^"]+)"[^>]*>/gi)];
      for (const match of termRefs) {
        const taxSlug = match[1]!;
        const termSlug = match[2]!;
        const termRow = await execGet(db
          .select({ id: terms.id })
          .from(terms)
          .where(and(eq(terms.taxonomySlug, taxSlug), eq(terms.slug, termSlug))));
        if (termRow) {
          await execRun(db.insert(postTerms).values({ postId, termId: termRow.id }).onConflictDoNothing());
        }
      }

      if (from && from !== to) {
        // A reserved or already redirected address is left as it is.
        await createRedirect(db, { fromPath: from, toUrl: to, statusCode: 301 }).then(
          () => (report.redirects! += 1),
          () => undefined
        );
      }

      if (wpType === 'page') report.importedPages += 1;
      else report.importedPosts += 1;
    } catch (err) {
      report.errors.push({
        item: title,
        error: err instanceof Error ? err.message : 'Unknown import error',
      });
    }
  }

  if (!options.preview) publicRouteCache.invalidateAll();
  return report;
}

/**
 * Imports an mayo JSON export file (`mayo-export-v1`).
 */
export async function importJsonExport(
  db: MayoDB,
  jsonContent: string,
  actorUserId: string,
  options: Pick<ImportOptions, 'sqlite'> = {}
): Promise<ImportReport> {
  const { customPostTypes, posts, terms } = schemaFor(db);
  const parsed = JSON.parse(jsonContent) as {
    data?: {
      postTypes?: Array<typeof customPostTypes.$inferInsert>;
      terms?: Array<typeof termsTable.$inferInsert>;
      posts?: Array<typeof postsTable.$inferInsert>;
    };
  };

  const payload = parsed.data ?? (parsed as unknown as NonNullable<typeof parsed.data>);
  const report: ImportReport = {
    importedTerms: 0,
    importedPosts: 0,
    importedPages: 0,
    skipped: 0,
    errors: [],
  };

  const imported: Array<typeof postsTable.$inferInsert & { id: string }> = [];
  // All or nothing: an item that cannot be written leaves the site as it was (scan A9).
  await execTransaction(db, async (tx) => {
    if (Array.isArray(payload.postTypes)) {
      for (const cpt of payload.postTypes) {
        await execRun(tx.insert(customPostTypes).values(cpt).onConflictDoNothing());
      }
    }

    // Ids and internal numbers (wpId) belong to the site that made the export: new rows get their
    // own, and parent links are moved to the new ids (or to the row this site already has).
    if (Array.isArray(payload.terms)) {
      const termIds = new Map<string, string>();
      const toInsert: Array<typeof termsTable.$inferInsert> = [];
      for (const t of payload.terms) {
        const exists = await execGet(tx
          .select({ id: terms.id })
          .from(terms)
          .where(and(eq(terms.taxonomySlug, t.taxonomySlug), eq(terms.slug, t.slug))));
        const newId = exists?.id ?? randomUUID();
        if (t.id) termIds.set(t.id, newId);
        if (!exists) toInsert.push({ ...t, id: newId });
      }
      for (const { wpId: _wpId, ...t } of toInsert) {
        await execRun(tx.insert(terms).values({ ...t, parentId: t.parentId ? termIds.get(t.parentId) ?? null : null }));
        report.importedTerms += 1;
      }
    }

    if (Array.isArray(payload.posts)) {
      const postIds = new Map<string, string>();
      const toInsert: Array<typeof postsTable.$inferInsert> = [];
      for (const p of payload.posts) {
        const exists = await execGet(tx
          .select({ id: posts.id })
          .from(posts)
          .where(and(eq(posts.postTypeSlug, p.postTypeSlug), eq(posts.slug, p.slug))));
        const newId = exists?.id ?? randomUUID();
        if (p.id) postIds.set(p.id, newId);
        if (exists) report.skipped += 1;
        else toInsert.push({ ...p, id: newId });
      }
      for (const { wpId: _wpId, ...p } of toInsert) {
        const row = {
          ...p,
          id: p.id!,
          parentId: p.parentId ? postIds.get(p.parentId) ?? null : null,
          authorId: actorUserId,
          featuredImageId: null,
        };
        await execRun(tx.insert(posts).values(row));
        imported.push(row);
        if (p.postTypeSlug === 'page') report.importedPages += 1;
        else report.importedPosts += 1;
      }
    }
  });

  // Only after the import is committed: a failed one must not leave search entries behind.
  if (options.sqlite) {
    for (const p of imported) {
      syncPostToFts(options.sqlite, {
        id: p.id,
        postTypeSlug: p.postTypeSlug,
        slug: p.slug,
        title: p.title,
        excerpt: p.excerpt ?? null,
        contentBlocks: p.contentBlocks,
        status: p.status ?? 'draft',
        visibility: p.visibility ?? 'public',
      });
    }
  }
  publicRouteCache.invalidateAll();
  return report;
}
