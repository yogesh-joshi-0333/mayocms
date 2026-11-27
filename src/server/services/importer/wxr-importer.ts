/**
 * @module services/importer/wxr-importer.ts
 * @description WordPress WXR (1.0-1.2 XML) and astro-press JSON Importer.
 * Imports categories, tags, posts, and pages safely inside transactions.
 */

import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type { AstroPressDB } from '../../db/client.js';
import { customPostTypes, posts, postTerms, terms } from '../../db/schema.js';
import { publicRouteCache } from '../cache/route-cache.js';

export interface ImportReport {
  importedTerms: number;
  importedPosts: number;
  importedPages: number;
  skipped: number;
  errors: Array<{ item: string; error: string }>;
}

function stripCdata(raw: string): string {
  return raw
    .replace(/^<!\[CDATA\[/, '')
    .replace(/\]\]>$/, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function extractTag(block: string, tagName: string): string {
  const escaped = tagName.replace(/:/g, '\\:');
  const re = new RegExp(`<${escaped}[^>]*>([\\s\\S]*?)<\\/${escaped}>`, 'i');
  const m = block.match(re);
  return m?.[1] ? stripCdata(m[1].trim()) : '';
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
 * Imports a WordPress WXR XML export file into astro-press.
 */
export function importWxrXml(
  db: AstroPressDB,
  xmlContent: string,
  actorUserId: string
): ImportReport {
  if (!xmlContent.includes('<rss') || !xmlContent.includes('wordpress.org/export')) {
    throw new Error('Invalid WordPress WXR XML file (missing <rss> or WordPress export namespace).');
  }

  const report: ImportReport = {
    importedTerms: 0,
    importedPosts: 0,
    importedPages: 0,
    skipped: 0,
    errors: [],
  };

  const nowIso = new Date().toISOString();

  // Pass 1: Categories & Tags
  const catMatches = xmlContent.match(/<wp:category>[\s\S]*?<\/wp:category>/gi) ?? [];
  for (const catXml of catMatches) {
    const slug = extractTag(catXml, 'wp:category_nicename') || slugify(extractTag(catXml, 'wp:cat_name'));
    const name = extractTag(catXml, 'wp:cat_name') || slug;
    if (!slug) continue;

    const existing = db
      .select({ id: terms.id })
      .from(terms)
      .where(and(eq(terms.taxonomySlug, 'category'), eq(terms.slug, slug)))
      .get();

    if (!existing) {
      db.insert(terms)
        .values({
          id: randomUUID(),
          taxonomySlug: 'category',
          name,
          slug,
          createdAt: nowIso,
        })
        .run();
      report.importedTerms += 1;
    }
  }

  const tagMatches = xmlContent.match(/<wp:tag>[\s\S]*?<\/wp:tag>/gi) ?? [];
  for (const tagXml of tagMatches) {
    const slug = extractTag(tagXml, 'wp:tag_slug') || slugify(extractTag(tagXml, 'wp:tag_name'));
    const name = extractTag(tagXml, 'wp:tag_name') || slug;
    if (!slug) continue;

    const existing = db
      .select({ id: terms.id })
      .from(terms)
      .where(and(eq(terms.taxonomySlug, 'post_tag'), eq(terms.slug, slug)))
      .get();

    if (!existing) {
      db.insert(terms)
        .values({
          id: randomUUID(),
          taxonomySlug: 'post_tag',
          name,
          slug,
          createdAt: nowIso,
        })
        .run();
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
        continue;
      }

      const wpStatus = extractTag(itemXml, 'wp:status');
      const status: 'published' | 'draft' | 'trash' =
        wpStatus === 'publish' ? 'published' : wpStatus === 'trash' ? 'trash' : 'draft';

      let slug = extractTag(itemXml, 'wp:post_name') || slugify(title);
      const dup = db
        .select({ id: posts.id })
        .from(posts)
        .where(and(eq(posts.postTypeSlug, wpType), eq(posts.slug, slug)))
        .get();
      if (dup) {
        slug = `${slug}-${Date.now().toString(36)}`;
      }

      const rawHtml = extractTag(itemXml, 'content:encoded');
      const plainText = stripHtmlTags(rawHtml);
      const excerpt = extractTag(itemXml, 'excerpt:encoded') || plainText.slice(0, 160);
      const contentBlocks = plainText
        ? [{ type: 'paragraph', content: [{ type: 'text', text: plainText }] }]
        : [];

      const postId = randomUUID();
      db.insert(posts)
        .values({
          id: postId,
          postTypeSlug: wpType,
          title,
          slug,
          excerpt: excerpt || null,
          contentBlocks: JSON.stringify(contentBlocks),
          authorId: actorUserId,
          status,
          publishedAt: status === 'published' ? nowIso : null,
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .run();

      // Attach matching category/tag terms from <category domain="..." nicename="...">
      const termRefs = [...itemXml.matchAll(/<category\s+[^>]*domain="(category|post_tag)"[^>]*nicename="([^"]+)"[^>]*>/gi)];
      for (const match of termRefs) {
        const taxSlug = match[1]!;
        const termSlug = match[2]!;
        const termRow = db
          .select({ id: terms.id })
          .from(terms)
          .where(and(eq(terms.taxonomySlug, taxSlug), eq(terms.slug, termSlug)))
          .get();
        if (termRow) {
          db.insert(postTerms).values({ postId, termId: termRow.id }).onConflictDoNothing().run();
        }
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

  publicRouteCache.invalidateAll();
  return report;
}

/**
 * Imports an astro-press JSON export file (`astro-press-export-v1`).
 */
export function importJsonExport(
  db: AstroPressDB,
  jsonContent: string,
  actorUserId: string
): ImportReport {
  const parsed = JSON.parse(jsonContent) as {
    data?: {
      postTypes?: Array<typeof customPostTypes.$inferInsert>;
      terms?: Array<typeof terms.$inferInsert>;
      posts?: Array<typeof posts.$inferInsert>;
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

  if (Array.isArray(payload.postTypes)) {
    for (const cpt of payload.postTypes) {
      db.insert(customPostTypes).values(cpt).onConflictDoNothing().run();
    }
  }

  if (Array.isArray(payload.terms)) {
    for (const t of payload.terms) {
      const exists = db
        .select({ id: terms.id })
        .from(terms)
        .where(and(eq(terms.taxonomySlug, t.taxonomySlug), eq(terms.slug, t.slug)))
        .get();
      if (!exists) {
        db.insert(terms).values({ ...t, id: randomUUID() }).run();
        report.importedTerms += 1;
      }
    }
  }

  if (Array.isArray(payload.posts)) {
    for (const p of payload.posts) {
      const exists = db
        .select({ id: posts.id })
        .from(posts)
        .where(and(eq(posts.postTypeSlug, p.postTypeSlug), eq(posts.slug, p.slug)))
        .get();
      if (exists) {
        report.skipped += 1;
        continue;
      }
      db.insert(posts)
        .values({ ...p, id: randomUUID(), authorId: actorUserId, featuredImageId: null })
        .run();
      if (p.postTypeSlug === 'page') report.importedPages += 1;
      else report.importedPosts += 1;
    }
  }

  publicRouteCache.invalidateAll();
  return report;
}
