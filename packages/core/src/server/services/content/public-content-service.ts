/**
 * @module services/content/public-content-service.ts
 * @description In-process read-only service queried directly by Astro SSR pages.
 * Eliminates loopback HTTP calls for public page rendering.
 *
 * Related: TASK-501, TASK-503, TASK-504
 */

import { join } from 'node:path';
import { and, asc, desc, eq, inArray, like, or } from 'drizzle-orm';
import { getDatabase } from '../../db/client.js';
import { searchPublishedFts } from './search-service.js';
import {
  comments,
  customFieldDefinitions,
  customPostTypes,
  menus,
  postCustomFields,
  posts,
  postTerms,
  siteSettings,
  terms,
  users,
} from '../../db/schema.js';
import { deserializeFieldValue } from '../schema/field-validator.js';
import { getSiteDir } from '../../config/paths.js';

export interface PublicSiteSettings {
  siteTitle: string;
  siteTagline: string;
  brandName: string;
  primaryColor: string;
  logoUrl: string;
}

export interface PublicNavLink {
  label: string;
  href: string;
}

export interface PublicPostDTO {
  id: string;
  postTypeSlug: string;
  title: string;
  slug: string;
  excerpt: string | null;
  contentBlocks: Array<Record<string, unknown>>;
  authorName: string;
  publishedAt: string | null;
  updatedAt: string;
  seoTitle: string | null;
  seoDescription: string | null;
  customFields: Record<string, unknown>;
}

function getDbPath(): string {
  const baseDir = getSiteDir();
  return process.env.DATABASE_PATH ?? join(baseDir, 'data', 'astro-press.db');
}

export function getPublicSiteSettings(): PublicSiteSettings {
  const { db } = getDatabase(getDbPath());
  const rows = db
    .select()
    .from(siteSettings)
    .where(eq(siteSettings.isPublic, true))
    .all();

  const map: Record<string, string> = {};
  for (const row of rows) {
    map[row.key] = row.value;
  }

  return {
    siteTitle: map.site_title ?? 'astro-press',
    siteTagline: map.site_tagline ?? '',
    brandName: map.brand_name ?? map.site_title ?? 'astro-press',
    primaryColor: map.primary_color ?? '#3b82f6',
    logoUrl: map.logo_url ?? '',
  };
}

export function getPublicNavigation(location: 'header' | 'footer' = 'header'): PublicNavLink[] {
  const { db } = getDatabase(getDbPath());

  const menuRow = db.select().from(menus).where(eq(menus.location, location)).get();
  if (menuRow) {
    try {
      const parsed = JSON.parse(menuRow.itemsJson) as Array<{ label: string; url: string }>;
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed.map((i) => ({ label: i.label, href: i.url }));
      }
    } catch {
      // Fallback below
    }
  }

  if (location === 'footer') return [];

  const types = db
    .select()
    .from(customPostTypes)
    .where(eq(customPostTypes.hasArchive, true))
    .orderBy(asc(customPostTypes.menuPosition))
    .all();

  const links: PublicNavLink[] = [{ label: 'Home', href: '/' }];
  for (const t of types) {
    links.push({ label: t.pluralName, href: `/${t.slug}` });
  }
  return links;
}

export interface PublicCommentDTO {
  id: string;
  authorName: string;
  content: string;
  createdAt: string;
}

export function getApprovedCommentsForPost(postId: string): PublicCommentDTO[] {
  const { db } = getDatabase(getDbPath());
  return db
    .select({
      id: comments.id,
      authorName: comments.authorName,
      content: comments.content,
      createdAt: comments.createdAt,
    })
    .from(comments)
    .where(and(eq(comments.postId, postId), eq(comments.status, 'approved')))
    .orderBy(asc(comments.createdAt))
    .all();
}

export function getPublishedPostsByTerm(
  taxonomySlug: string,
  termSlug: string
): { term: { name: string; slug: string; description: string | null } | null; items: PublicPostDTO[] } {
  const { db } = getDatabase(getDbPath());
  const termRow = db
    .select()
    .from(terms)
    .where(and(eq(terms.taxonomySlug, taxonomySlug), eq(terms.slug, termSlug)))
    .get();

  if (!termRow) return { term: null, items: [] };

  const rows = db
    .select({
      id: posts.id,
      postTypeSlug: posts.postTypeSlug,
      title: posts.title,
      slug: posts.slug,
      excerpt: posts.excerpt,
      contentBlocks: posts.contentBlocks,
      publishedAt: posts.publishedAt,
      updatedAt: posts.updatedAt,
      seoTitle: posts.seoTitle,
      seoDescription: posts.seoDescription,
      authorName: users.displayName,
    })
    .from(postTerms)
    .innerJoin(posts, eq(postTerms.postId, posts.id))
    .innerJoin(users, eq(posts.authorId, users.id))
    .where(and(eq(postTerms.termId, termRow.id), eq(posts.status, 'published')))
    .orderBy(desc(posts.publishedAt))
    .all();

  return {
    term: { name: termRow.name, slug: termRow.slug, description: termRow.description },
    items: rows.map((r) => ({
      id: r.id,
      postTypeSlug: r.postTypeSlug,
      title: r.title,
      slug: r.slug,
      excerpt: r.excerpt,
      contentBlocks: JSON.parse(r.contentBlocks) as Array<Record<string, unknown>>,
      authorName: r.authorName,
      publishedAt: r.publishedAt,
      updatedAt: r.updatedAt,
      seoTitle: r.seoTitle,
      seoDescription: r.seoDescription,
      customFields: hydratePostCustomFields(r.id, r.postTypeSlug),
    })),
  };
}

export function searchPublishedPosts(query: string): PublicPostDTO[] {
  const q = query.trim();
  if (!q) return [];
  const { db, sqlite } = getDatabase(getDbPath());

  const ftsHits = searchPublishedFts(sqlite, q, 30);
  if (ftsHits.length > 0) {
    const hitIds = ftsHits.map((h) => h.id);
    const rows = db
      .select({
        id: posts.id,
        postTypeSlug: posts.postTypeSlug,
        title: posts.title,
        slug: posts.slug,
        excerpt: posts.excerpt,
        contentBlocks: posts.contentBlocks,
        publishedAt: posts.publishedAt,
        updatedAt: posts.updatedAt,
        seoTitle: posts.seoTitle,
        seoDescription: posts.seoDescription,
        authorName: users.displayName,
      })
      .from(posts)
      .innerJoin(users, eq(posts.authorId, users.id))
      .where(and(eq(posts.status, 'published'), inArray(posts.id, hitIds)))
      .all();

    const byId = new Map(rows.map((r) => [r.id, r]));
    return hitIds
      .map((id) => byId.get(id))
      .filter((r): r is NonNullable<typeof r> => Boolean(r))
      .map((r) => ({
        id: r.id,
        postTypeSlug: r.postTypeSlug,
        title: r.title,
        slug: r.slug,
        excerpt: r.excerpt,
        contentBlocks: JSON.parse(r.contentBlocks) as Array<Record<string, unknown>>,
        authorName: r.authorName,
        publishedAt: r.publishedAt,
        updatedAt: r.updatedAt,
        seoTitle: r.seoTitle,
        seoDescription: r.seoDescription,
        customFields: {},
      }));
  }

  const pattern = `%${q}%`;

  const rows = db
    .select({
      id: posts.id,
      postTypeSlug: posts.postTypeSlug,
      title: posts.title,
      slug: posts.slug,
      excerpt: posts.excerpt,
      contentBlocks: posts.contentBlocks,
      publishedAt: posts.publishedAt,
      updatedAt: posts.updatedAt,
      seoTitle: posts.seoTitle,
      seoDescription: posts.seoDescription,
      authorName: users.displayName,
    })
    .from(posts)
    .innerJoin(users, eq(posts.authorId, users.id))
    .where(
      and(
        eq(posts.status, 'published'),
        or(like(posts.title, pattern), like(posts.excerpt, pattern), like(posts.contentBlocks, pattern))
      )
    )
    .orderBy(desc(posts.publishedAt))
    .limit(30)
    .all();

  return rows.map((r) => ({
    id: r.id,
    postTypeSlug: r.postTypeSlug,
    title: r.title,
    slug: r.slug,
    excerpt: r.excerpt,
    contentBlocks: JSON.parse(r.contentBlocks) as Array<Record<string, unknown>>,
    authorName: r.authorName,
    publishedAt: r.publishedAt,
    updatedAt: r.updatedAt,
    seoTitle: r.seoTitle,
    seoDescription: r.seoDescription,
    customFields: hydratePostCustomFields(r.id, r.postTypeSlug),
  }));
}

function hydratePostCustomFields(postId: string, postTypeSlug: string): Record<string, unknown> {
  const { db } = getDatabase(getDbPath());
  const cpt = db
    .select()
    .from(customPostTypes)
    .where(eq(customPostTypes.slug, postTypeSlug))
    .get();
  if (!cpt) return {};

  const defs = db
    .select()
    .from(customFieldDefinitions)
    .where(eq(customFieldDefinitions.postTypeId, cpt.id))
    .all();
  if (defs.length === 0) return {};

  const defMap = new Map(defs.map((d) => [d.id, d]));
  const values = db
    .select()
    .from(postCustomFields)
    .where(eq(postCustomFields.postId, postId))
    .all();

  const out: Record<string, unknown> = {};
  for (const v of values) {
    const def = defMap.get(v.fieldDefinitionId);
    if (def) {
      out[def.fieldKey] = deserializeFieldValue(def.fieldType, v.fieldValue);
    }
  }
  return out;
}

export function getPublishedPosts(
  postTypeSlug?: string,
  limit: number = 20
): PublicPostDTO[] {
  const { db } = getDatabase(getDbPath());
  const condition = postTypeSlug
    ? and(eq(posts.status, 'published'), eq(posts.postTypeSlug, postTypeSlug))
    : eq(posts.status, 'published');

  const rows = db
    .select({
      id: posts.id,
      postTypeSlug: posts.postTypeSlug,
      title: posts.title,
      slug: posts.slug,
      excerpt: posts.excerpt,
      contentBlocks: posts.contentBlocks,
      publishedAt: posts.publishedAt,
      updatedAt: posts.updatedAt,
      seoTitle: posts.seoTitle,
      seoDescription: posts.seoDescription,
      authorName: users.displayName,
    })
    .from(posts)
    .innerJoin(users, eq(posts.authorId, users.id))
    .where(condition)
    .orderBy(desc(posts.isSticky), desc(posts.publishedAt), desc(posts.createdAt))
    .limit(limit)
    .all();

  return rows.map((r) => ({
    id: r.id,
    postTypeSlug: r.postTypeSlug,
    title: r.title,
    slug: r.slug,
    excerpt: r.excerpt,
    contentBlocks: JSON.parse(r.contentBlocks) as Array<Record<string, unknown>>,
    authorName: r.authorName,
    publishedAt: r.publishedAt,
    updatedAt: r.updatedAt,
    seoTitle: r.seoTitle,
    seoDescription: r.seoDescription,
    customFields: hydratePostCustomFields(r.id, r.postTypeSlug),
  }));
}

export function getPublishedPostBySlug(
  postTypeSlug: string,
  slug: string
): PublicPostDTO | null {
  const { db } = getDatabase(getDbPath());
  const row = db
    .select({
      id: posts.id,
      postTypeSlug: posts.postTypeSlug,
      title: posts.title,
      slug: posts.slug,
      excerpt: posts.excerpt,
      contentBlocks: posts.contentBlocks,
      publishedAt: posts.publishedAt,
      updatedAt: posts.updatedAt,
      seoTitle: posts.seoTitle,
      seoDescription: posts.seoDescription,
      authorName: users.displayName,
    })
    .from(posts)
    .innerJoin(users, eq(posts.authorId, users.id))
    .where(
      and(
        eq(posts.postTypeSlug, postTypeSlug),
        eq(posts.slug, slug),
        eq(posts.status, 'published')
      )
    )
    .get();

  if (!row) return null;

  return {
    id: row.id,
    postTypeSlug: row.postTypeSlug,
    title: row.title,
    slug: row.slug,
    excerpt: row.excerpt,
    contentBlocks: JSON.parse(row.contentBlocks) as Array<Record<string, unknown>>,
    authorName: row.authorName,
    publishedAt: row.publishedAt,
    updatedAt: row.updatedAt,
    seoTitle: row.seoTitle,
    seoDescription: row.seoDescription,
    customFields: hydratePostCustomFields(row.id, row.postTypeSlug),
  };
}

export function getArchivePostType(slug: string): { slug: string; pluralName: string; description: string | null } | null {
  const { db } = getDatabase(getDbPath());
  const cpt = db
    .select({
      slug: customPostTypes.slug,
      pluralName: customPostTypes.pluralName,
      description: customPostTypes.description,
      hasArchive: customPostTypes.hasArchive,
    })
    .from(customPostTypes)
    .where(eq(customPostTypes.slug, slug))
    .get();

  if (!cpt || !cpt.hasArchive) return null;
  return { slug: cpt.slug, pluralName: cpt.pluralName, description: cpt.description };
}
