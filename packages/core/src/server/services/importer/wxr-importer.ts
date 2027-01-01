/**
 * @module services/importer/wxr-importer.ts
 * @description WordPress WXR (1.0-1.2 XML) and mayo JSON Importer.
 * Imports categories, tags, posts, and pages safely inside transactions.
 */

import { cleanMetaDescription } from '../../../shared/seo.js';
import { createHash, randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { schemaFor, type MayoDB } from '../../db/client.js';
import { execGet, execRun, execTransaction } from '../../db/async-adapter.js';
import type { posts as postsTable, terms as termsTable } from '../../db/schema.js';
import { publicRouteCache } from '../cache/route-cache.js';
import { createRedirect, invalidateRedirectCache, RedirectError } from '../content/redirect-service.js';
import { hashPostPassword, POST_PASSWORD_MAX } from '../content/post-password.js';
import { syncPostToFts } from '../content/search-service.js';
import { parseGutenbergToTipTap } from './gutenberg-parser.js';
import { decodeHtml } from './html-entities.js';
import { classicText, convertShortcodes, oldSiteLinks, PictureCopier, rewriteAddresses, type WpAttachment } from './wxr-content.js';
import { slugifyImportedSlug, slugifyText } from '../slugify.js';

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
  /** Pictures now in this site's media library. In a preview: pictures an import would try to copy. */
  pictures?: number;
  /** Attachment items in the file that carry a file address (copied with pictures on, referenced or not). */
  attachments?: number;
  /** Pictures that still load from the old site. */
  picturesFailed?: Array<{ url: string; error: string }>;
  /** Links in the text that still point to the old site. */
  oldLinks?: number;
  /** Shortcodes left as text, by name. */
  shortcodes?: Record<string, number>;
}

/**
 * Exact-repeat fingerprint of one WXR item (task 76): type, address, title,
 * status and raw body. Re-importing the same file finds the fingerprint of
 * the post it already made and skips the item instead of duplicating it
 * under a new address; a changed item fingerprints differently and imports.
 */
export function wxrItemFingerprint(item: { postType: string; slug: string; title: string; status: string; rawHtml: string }): string {
  return createHash('sha256')
    .update([item.postType, item.slug, item.title, item.status, item.rawHtml].join('\0'))
    .digest('hex');
}

export interface ImportOptions {
  preview?: boolean;
  /** Redirect each published item's old WordPress address to its new one, so links and rankings survive. */
  redirects?: boolean;
  /** The SQLite handle, when the site runs on SQLite: imported posts are added to the search index (scan B15). */
  sqlite?: Database.Database;
  /** Copy the pictures of the old site into the media library. */
  pictures?: boolean;
  /** Replaces the download in tests. */
  fetchPicture?: (url: string) => Promise<Buffer>;
  onProgress?: (done: number, total: number) => void;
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

function slugify(input: string): string {
  return (
    slugifyText(input) || `imported-${Date.now()}`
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

  const { posts, postTerms, terms, siteSettings } = schemaFor(db);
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
    pictures: 0,
    attachments: 0,
    picturesFailed: [],
    oldLinks: 0,
    shortcodes: {},
  };

  const nowIso = new Date().toISOString();

  /** Term ids by `taxonomy/slug`, so a term is looked up or made once. */
  const termIds = new Map<string, string>();
  const ensureTerm = async (taxonomySlug: string, slug: string, name: string): Promise<string> => {
    const key = `${taxonomySlug}/${slug}`;
    const known = termIds.get(key);
    if (known) return known;
    const existing = await execGet(db
      .select({ id: terms.id })
      .from(terms)
      .where(and(eq(terms.taxonomySlug, taxonomySlug), eq(terms.slug, slug))));
    const id = existing?.id ?? randomUUID();
    if (!existing) {
      if (!options.preview) await execRun(db.insert(terms).values({ id, taxonomySlug, name, slug, createdAt: nowIso }));
      report.importedTerms += 1;
    }
    termIds.set(key, id);
    return id;
  };

  // Pass 1: Categories & Tags
  for (const [block, taxonomy, slugTag, nameTag] of [
    ['wp:category', 'category', 'wp:category_nicename', 'wp:cat_name'],
    ['wp:tag', 'post_tag', 'wp:tag_slug', 'wp:tag_name'],
  ] as const) {
    for (const xml of xmlContent.match(new RegExp(`<${block}>[\\s\\S]*?</${block}>`, 'gi')) ?? []) {
      const name = decodeHtml(extractTag(xml, nameTag));
      const slug = slugifyImportedSlug(extractTag(xml, slugTag), name) || slugify(name);
      if (slug) await ensureTerm(taxonomy, slug, name || slug);
    }
  }

  // Pass 2: the new address of every item, so that links between them can be set in one go
  const itemMatches = xmlContent.match(/<item>[\s\S]*?<\/item>/gi) ?? [];
  const attachments = new Map<string, WpAttachment>();
  const byPath = new Map<string, string>();
  const byId = new Map<string, string>();
  const usedSlugs = new Set<string>();
  const plans: Array<{ itemXml: string; title: string; wpId: string; wpType: 'post' | 'page'; status: MayoStatus; slug: string; from: string | null; to: string; fingerprint: string }> = [];
  const seenFingerprints = new Set<string>();
  for (const itemXml of itemMatches) {
    const wpType = extractTag(itemXml, 'wp:post_type') || 'post';
    const wpId = extractTag(itemXml, 'wp:post_id');
    if (wpType !== 'post' && wpType !== 'page') {
      const url = wpType === 'attachment' ? extractTag(itemXml, 'wp:attachment_url') : '';
      if (url) attachments.set(wpId, { id: wpId, url, alt: postMeta(itemXml, '_wp_attachment_image_alt'), parent: extractTag(itemXml, 'wp:post_parent') });
      report.skipped += 1;
      report.skippedTypes![wpType] = (report.skippedTypes![wpType] ?? 0) + 1;
      continue;
    }
    // Titles are stored as HTML text ("Tom &amp; Jerry"); here they are plain text.
    const title = decodeHtml(extractTag(itemXml, 'title')) || 'Untitled';
    const mayoStatus = postMeta(itemXml, '_mayo_status');
    const fileStatus: MayoStatus = MAYO_STATUSES.has(mayoStatus)
      ? (mayoStatus as MayoStatus)
      : WP_TO_MAYO_STATUS[extractTag(itemXml, 'wp:status')] ?? 'draft';
    // Scheduled without a readable date would go live at once, so it waits as a draft.
    const undated = !Number.isFinite(Date.parse(extractTag(itemXml, 'wp:post_date')));
    const status: MayoStatus = fileStatus === 'scheduled' && undated ? 'draft' : fileStatus;

    const addressOf = (s: string) => (wpType === 'page' ? `/${s}` : `/${wpType}/${s}`);
    let slug = extractTag(itemXml, 'wp:post_name') || slugify(title);
    const fingerprint = wxrItemFingerprint({
      postType: wpType, slug, title, status,
      rawHtml: extractTag(itemXml, 'content:encoded'),
    });
    // Exact repeat (same file imported again, or the item twice in one file): skip, keep links pointing at the first copy.
    const priorRow = seenFingerprints.has(fingerprint)
      ? null
      : await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, `wxr_fingerprint:${fingerprint}`)));
    const priorPost = priorRow?.value
      ? await execGet(db.select({ slug: posts.slug, postTypeSlug: posts.postTypeSlug }).from(posts).where(eq(posts.id, priorRow.value)))
      : null;
    if (seenFingerprints.has(fingerprint) || priorPost) {
      report.skipped += 1;
      report.skippedTypes!['already-imported'] = (report.skippedTypes!['already-imported'] ?? 0) + 1;
      const existingTo = priorPost ? (priorPost.postTypeSlug === 'page' ? `/${priorPost.slug}` : `/${priorPost.postTypeSlug}/${priorPost.slug}`) : addressOf(slug);
      const old = oldPath(extractTag(itemXml, 'link'));
      if (old) byPath.set(old, existingTo);
      if (wpId) byId.set(wpId, existingTo);
      continue;
    }
    seenFingerprints.add(fingerprint);
    const dup = usedSlugs.has(addressOf(slug)) || (await execGet(db
      .select({ id: posts.id })
      .from(posts)
      .where(and(eq(posts.postTypeSlug, wpType), eq(posts.slug, slug)))));
    // An address this site already serves must keep showing what it shows now.
    const taken = dup ? addressOf(slug) : null;
    if (dup) {
      const base = slug;
      for (let n = 2; ; n++) {
        slug = `${base}-${n}`;
        if (usedSlugs.has(addressOf(slug))) continue;
        const clash = await execGet(db.select({ id: posts.id }).from(posts).where(and(eq(posts.postTypeSlug, wpType), eq(posts.slug, slug))));
        if (!clash) break;
      }
      report.renamed! += 1;
    }
    const to = addressOf(slug);
    usedSlugs.add(to);

    const link = extractTag(itemXml, 'link');
    const old = oldPath(link);
    if (old) byPath.set(old, to);
    if (wpId) byId.set(wpId, to);
    const from = options.redirects && status === 'published' && old !== taken && old !== to ? old : null;
    plans.push({ itemXml, title, wpId, wpType, status, slug, from, to, fingerprint });
    if (plans.length % 50 === 0) await new Promise(setImmediate);
  }

  report.attachments = attachments.size;
  /** Distinct picture addresses a preview says an import would copy (each address once, like the copier). */
  const previewPictures = new Set<string>();
  const { isOld, target } = oldSiteLinks(
    [extractTag(xmlContent, 'wp:base_blog_url'), extractTag(xmlContent, 'wp:base_site_url'), extractTag(xmlContent.slice(0, xmlContent.indexOf('<item>') >>> 0), 'link')],
    byPath,
    byId
  );
  const copier = new PictureCopier(db, actorUserId, new Map([...attachments.values()].filter((a) => a.alt).map((a) => [a.url, a.alt])), options.fetchPicture);
  const ownPictures = new Set([...attachments.values()].map((a) => a.url));
  /** The copy of a picture, or its old address. Pictures of other websites stay where they are. */
  const picture = async (src: string): Promise<string> =>
    options.pictures && (isOld(src) || ownPictures.has(src)) ? (await copier.copy(src))?.url ?? src : src;
  const newLink = async (href: string): Promise<string> => {
    const url = isOld(href);
    if (!url) return href;
    const to = target(url);
    if (to) return to;
    if (/\.(jpe?g|png|gif|webp|avif|pdf)$/i.test(url.pathname)) {
      const copy = await picture(href);
      if (copy !== href) return copy;
    }
    report.oldLinks! += 1;
    return href;
  };

  // Pass 3: Posts & Pages
  let done = 0;
  for (const { itemXml, title, wpId, wpType, status, slug, from, to, fingerprint } of plans) {
    try {
      const rawHtml = classicText(extractTag(itemXml, 'content:encoded')).replace(/\[\/?caption[^[\]]*\]/gi, '');
      const contentBlocks = convertShortcodes(parseGutenbergToTipTap(rawHtml), wpId, attachments, report.shortcodes!);
      const itemTerms: string[] = [];
      for (const [, taxonomy, termSlug, label] of itemXml.matchAll(/<category\s+[^>]*domain="(category|post_tag)"[^>]*nicename="([^"]+)"[^>]*>([\s\S]*?)<\/category>/gi)) {
        const termName = decodeHtml(decodeXmlText(label!.trim()));
        itemTerms.push(await ensureTerm(taxonomy!, slugifyImportedSlug(termSlug!, termName) || slugify(termName), termName || termSlug!));
      }
      if (options.preview) {
        if (from) report.redirects! += 1;
        // Count exactly what a real import would copy, without fetching anything:
        // old-site/own pictures in the text, old-site file links, and the featured picture.
        const countPicture = async (src: string): Promise<string> => {
          if (options.pictures && (isOld(src) || ownPictures.has(src))) previewPictures.add(src);
          return src;
        };
        await rewriteAddresses(contentBlocks, countPicture, async (href) => {
          const url = isOld(href);
          if (!url) return href;
          if (target(url)) return href;
          if (/\.(jpe?g|png|gif|webp|avif|pdf)$/i.test(url.pathname)) {
            await countPicture(href);
            if (options.pictures) return href;
          }
          report.oldLinks! += 1;
          return href;
        });
        const thumb = options.pictures ? attachments.get(postMeta(itemXml, '_thumbnail_id')) : undefined;
        if (thumb) previewPictures.add(thumb.url);
      } else {
        await rewriteAddresses(contentBlocks, picture, newLink);
        const thumbnail = options.pictures ? attachments.get(postMeta(itemXml, '_thumbnail_id')) : undefined;
        const featuredImageId = thumbnail ? (await copier.copy(thumbnail.url))?.id ?? null : null;

        // A post that had a password stays protected: members-only first, then the password, then public.
        const itemPassword = extractTag(itemXml, 'wp:post_password');
        const passwordHash = itemPassword && itemPassword.length <= POST_PASSWORD_MAX ? await hashPostPassword(itemPassword) : null;
        const visibility = postMeta(itemXml, '_mayo_visibility') === 'members' ? 'members' : passwordHash ? 'password' : 'public';
        const postDate = Date.parse(extractTag(itemXml, 'wp:post_date'));
        const publishedAt =
          status === 'published' || status === 'scheduled'
            ? Number.isFinite(postDate) ? new Date(postDate).toISOString() : nowIso
            : null;
        const ownExcerpt = extractTag(itemXml, 'excerpt:encoded');
        // A protected post keeps its own excerpt only: a summary cut from its text would show the text.
        const excerpt = ownExcerpt || (visibility === 'password' ? null : cleanMetaDescription(rawHtml.replace(/\[[^[\]]*\]/g, ' ')) || null);
        const wpMenuOrder = Number.parseInt(extractTag(itemXml, 'wp:menu_order'), 10);
        const menuOrder = Number.isInteger(wpMenuOrder) ? Math.max(-1000000, Math.min(1000000, wpMenuOrder)) : 0;
        const row = { id: randomUUID(), postTypeSlug: wpType, title, slug, excerpt, contentBlocks: JSON.stringify(contentBlocks), status, visibility, menuOrder, postPasswordHash: visibility === 'password' ? passwordHash : null } as const;
        // One item is written whole or not at all, and one transaction is much faster than many writes.
        await execTransaction(db, async (tx) => {
          await execRun(tx.insert(posts).values({ ...row, authorId: actorUserId, featuredImageId, publishedAt, createdAt: nowIso, updatedAt: nowIso }));
          await execRun(tx.insert(siteSettings).values({ key: `wxr_fingerprint:${fingerprint}`, value: row.id, isPublic: false })
            .onConflictDoUpdate({ target: siteSettings.key, set: { value: row.id, isPublic: false } }));
          for (const termId of itemTerms) await execRun(tx.insert(postTerms).values({ postId: row.id, termId }).onConflictDoNothing());
          if (options.sqlite) syncPostToFts(options.sqlite, row);
          if (from) {
            // A reserved or already redirected address is left as it is (refused before anything is written).
            await createRedirect(tx, { fromPath: from, toUrl: to, statusCode: 301 }).then(
              () => (report.redirects! += 1),
              (err: unknown) => {
                if (!(err instanceof RedirectError)) throw err;
              }
            );
          }
        });
      }
      if (wpType === 'page') report.importedPages += 1;
      else report.importedPosts += 1;
    } catch (err) {
      report.errors.push({
        item: title,
        error: err instanceof Error ? err.message : 'Unknown import error',
      });
    }
    options.onProgress?.(++done, plans.length);
    // SQLite answers without waiting, so without this no visitor is served until the import ends.
    await new Promise(setImmediate);
  }
  // Attachments no post references still belong in the media library.
  if (options.pictures) {
    for (const attachment of attachments.values()) {
      if (!/\.(jpe?g|png|gif|webp|avif|svg|pdf)(\?|$)/i.test(attachment.url)) continue;
      if (options.preview) previewPictures.add(attachment.url);
      else {
        await copier.copy(attachment.url);
        await new Promise(setImmediate);
      }
    }
  }
  report.pictures = options.preview ? previewPictures.size : copier.copied;
  report.picturesFailed = copier.failed;

  if (!options.preview) {
    invalidateRedirectCache();
    publicRouteCache.invalidateAll();
  }
  return report;
}

/**
 * Imports an mayo JSON export file (`mayo-export-v1`).
 */
const short = z.string().max(500);
const maybe = z.string().max(5000).nullable().optional();
/** A post row of a JSON export: only the known columns are kept, each with its type and its allowed values. */
const JsonPostRow = z.object({
  id: z.string().min(1).max(100).optional(),
  postTypeSlug: z.string().min(1).max(100),
  title: z.string().max(1000),
  slug: z.string().min(1).max(500),
  excerpt: z.string().max(100_000).nullable().optional(),
  contentBlocks: z.string().max(1_500_000).refine((v) => { try { JSON.parse(v); return true; } catch { return false; } }, 'must be JSON text'),
  status: z.enum(['draft', 'pending', 'published', 'private', 'scheduled', 'archived', 'trash']).optional(),
  visibility: z.enum(['public', 'members', 'password']).optional(),
  postPasswordHash: short.nullable().optional(),
  isSticky: z.boolean().optional(),
  menuOrder: z.number().int().min(-1000000).max(1000000).optional(),
  publishedAt: maybe,
  seoTitle: maybe,
  seoDescription: maybe,
  ogImage: maybe,
  parentId: short.nullable().optional(),
  locale: z.string().min(1).max(20).optional(),
  translationGroupId: short.nullable().optional(),
  createdAt: z.string().max(40).optional(),
  updatedAt: z.string().max(40).optional(),
});

/** Post rows for an export file: the password hash of a protected post is left out. */
export function withoutPostPasswords<T extends { postPasswordHash?: unknown }>(rows: T[]): Array<Omit<T, 'postPasswordHash'>> {
  return rows.map(({ postPasswordHash: _hash, ...rest }) => rest);
}

/** Checks every post row before anything is written; a password is kept only on a password post that has one. */
function cleanJsonPosts(rows: unknown[]): Array<typeof postsTable.$inferInsert> {
  return rows.map((row, i) => {
    const parsed = JsonPostRow.safeParse(row);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new Error(`Post ${i + 1} of the file is not valid (${issue?.path.join('.') || 'row'}: ${issue?.message ?? 'wrong type'}).`);
    }
    const { postPasswordHash, ...rest } = parsed.data;
    // The export leaves the hash out: a protected post without one comes in private (members only), never public.
    if (rest.visibility === 'password' && !postPasswordHash) return { ...rest, visibility: 'members', postPasswordHash: null } as typeof postsTable.$inferInsert;
    return { ...rest, ...(rest.visibility === 'password' ? { postPasswordHash } : { postPasswordHash: null }) } as typeof postsTable.$inferInsert;
  });
}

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
  if (Array.isArray(payload.posts)) payload.posts = cleanJsonPosts(payload.posts);
  const report: ImportReport = {
    importedTerms: 0,
    importedPosts: 0,
    importedPages: 0,
    skipped: 0,
    skippedTypes: {},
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
        if (exists) { report.skipped += 1; report.skippedTypes!['already-imported'] = (report.skippedTypes!['already-imported'] ?? 0) + 1; }
        else toInsert.push({ ...p, id: newId });
      }
      // Parent links are written in a second pass: parent_id is a foreign key,
      // and the export may list a child before its parent. A parent that is not
      // in the export, the post itself, or a link that would make a cycle
      // imports as no parent instead of failing the whole import.
      const parentLinks: Array<{ id: string; parentId: string }> = [];
      for (const { wpId: _wpId, ...p } of toInsert) {
        const row = {
          ...p,
          id: p.id!,
          parentId: null,
          authorId: actorUserId,
          featuredImageId: null,
        };
        await execRun(tx.insert(posts).values(row));
        imported.push(row);
        const parentId = p.parentId ? postIds.get(p.parentId) ?? null : null;
        if (parentId && parentId !== row.id) parentLinks.push({ id: row.id, parentId });
        if (p.postTypeSlug === 'page') report.importedPages += 1;
        else report.importedPosts += 1;
      }
      const linkedParent = new Map<string, string>();
      for (const link of parentLinks) {
        let cursor: string | undefined = link.parentId;
        let cycle = false;
        for (let depth = 0; cursor && depth < 50; depth++) {
          if (cursor === link.id) { cycle = true; break; }
          cursor = linkedParent.get(cursor);
        }
        if (cycle || cursor) continue;
        linkedParent.set(link.id, link.parentId);
        await execRun(tx.update(posts).set({ parentId: link.parentId }).where(eq(posts.id, link.id)));
        const row = imported.find((r) => r.id === link.id);
        if (row) row.parentId = link.parentId;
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
