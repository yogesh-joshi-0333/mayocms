import { desc, eq, ne, sql } from 'drizzle-orm';
import type { MayoDB } from '../../db/client.js';
import { execAll, execGet } from '../../db/async-adapter.js';
import {
  customPostTypes,
  mediaAssets,
  menus,
  plugins,
  postCustomFields,
  postRevisions,
  posts,
  siteSettings,
  terms,
} from '../../db/schema.js';
import { getLocaleConfig } from '../content/i18n-service.js';
import { getEnvConfig } from '../../config/env.js';
import { mediaPublicUrl } from '../media/storage-provider.js';

export async function runSiteSummary(db: MayoDB) {
  const [allPosts, allPlugins, themeRow, languages] = await Promise.all([
    execAll(db.select({ postTypeSlug: posts.postTypeSlug, status: posts.status }).from(posts)),
    execAll(db.select({ slug: plugins.slug, name: plugins.name, isActive: plugins.isActive }).from(plugins)),
    execGet(db.select().from(siteSettings).where(eq(siteSettings.key, 'active_theme'))),
    getLocaleConfig(db),
  ]);

  const countMap = new Map<string, number>();
  for (const p of allPosts) {
    const k = `${p.postTypeSlug}::${p.status}`;
    countMap.set(k, (countMap.get(k) ?? 0) + 1);
  }
  const counts = Array.from(countMap.entries()).map(([k, count]) => {
    const [postType, status] = k.split('::');
    return { postType, status, count };
  });

  return {
    totalPosts: allPosts.length,
    counts,
    languages,
    plugins: allPlugins,
    activeTheme: themeRow?.value ?? 'default',
  };
}

export async function runSeoAudit(db: MayoDB) {
  const [nonTrashedPosts, allMedia] = await Promise.all([
    execAll(
      db
        .select({
          id: posts.id,
          postTypeSlug: posts.postTypeSlug,
          title: posts.title,
          slug: posts.slug,
          status: posts.status,
          seoTitle: posts.seoTitle,
          seoDescription: posts.seoDescription,
        })
        .from(posts)
        .where(ne(posts.status, 'trash'))
    ),
    execAll(
      db
        .select({
          id: mediaAssets.id,
          fileName: mediaAssets.fileName,
          originalName: mediaAssets.originalName,
          mimeType: mediaAssets.mimeType,
          altText: mediaAssets.altText,
        })
        .from(mediaAssets)
        .where(sql`${mediaAssets.deletedAt} IS NULL`)
    ),
  ]);

  const missingSeoTitle = nonTrashedPosts
    .filter((p) => !p.seoTitle || !p.seoTitle.trim())
    .map((p) => ({ id: p.id, postType: p.postTypeSlug, slug: p.slug, title: p.title }));

  const missingSeoDescription = nonTrashedPosts
    .filter((p) => !p.seoDescription || !p.seoDescription.trim())
    .map((p) => ({ id: p.id, postType: p.postTypeSlug, slug: p.slug, title: p.title }));

  const byTitle = new Map<string, { title: string; ids: string[] }>();
  for (const p of nonTrashedPosts) {
    // Untitled posts are not duplicates of each other, and titles that differ
    // only in case or spacing read as the same title in search results.
    const title = typeof p.title === 'string' ? p.title.trim().replace(/\s+/g, ' ') : '';
    if (!title) continue;
    const key = title.toLowerCase();
    const entry = byTitle.get(key) ?? { title, ids: [] };
    entry.ids.push(p.id);
    byTitle.set(key, entry);
  }
  const duplicateTitles = Array.from(byTitle.values())
    .filter(({ ids }) => ids.length > 1)
    .map(({ title, ids }) => ({ title, postIds: ids }));

  const imagesMissingAlt = allMedia
    .filter((m) => m.mimeType.startsWith('image/') && (!m.altText || !m.altText.trim()))
    .map((m) => ({ id: m.id, fileName: m.fileName, originalName: m.originalName }));

  return {
    missingSeoTitle,
    missingSeoDescription,
    duplicateTitles,
    imagesMissingAlt,
  };
}

export async function runUnusedMedia(db: MayoDB) {
  const [allMedia, allPosts, allFields, allSettings, allMenus, allRevisions] = await Promise.all([
    execAll(db.select().from(mediaAssets).where(sql`${mediaAssets.deletedAt} IS NULL`)),
    execAll(
      db
        .select({
          featuredImageId: posts.featuredImageId,
          ogImage: posts.ogImage,
          contentBlocks: posts.contentBlocks,
        })
        .from(posts)
    ),
    execAll(db.select({ fieldValue: postCustomFields.fieldValue }).from(postCustomFields)),
    execAll(db.select({ value: siteSettings.value }).from(siteSettings)),
    execAll(db.select({ itemsJson: menus.itemsJson }).from(menus)),
    execAll(db.select({ contentBlocks: postRevisions.contentBlocks }).from(postRevisions)),
  ]);

  const featuredIds = new Set<string>();
  const haystackParts: string[] = [];
  for (const p of allPosts) {
    if (p.featuredImageId) featuredIds.add(p.featuredImageId);
    if (p.ogImage) haystackParts.push(p.ogImage);
    haystackParts.push(p.contentBlocks);
  }
  for (const f of allFields) if (f.fieldValue) haystackParts.push(f.fieldValue);
  for (const s of allSettings) haystackParts.push(s.value);
  for (const m of allMenus) haystackParts.push(m.itemsJson);
  // A file in an older revision is still needed to restore that revision.
  for (const r of allRevisions) haystackParts.push(r.contentBlocks);
  const haystack = haystackParts.join('\n');

  const items = allMedia
    .filter((m) => {
      if (featuredIds.has(m.id)) return false;
      if (haystack.includes(m.id) || haystack.includes(m.fileName)) return false;
      // A picture referenced only by a resized copy ("photo-thumb.webp" for
      // "photo.webp") or by its URL-encoded name is still in use; calling it
      // unused invites deleting a live image.
      const dot = m.fileName.lastIndexOf('.');
      const stem = dot > 0 ? m.fileName.slice(0, dot) : m.fileName;
      const ext = dot > 0 ? m.fileName.slice(dot) : '';
      const names = [m.fileName, `${stem}-thumb${ext}`, `${stem}-med${ext}`, `${stem}-large${ext}`, `${stem}-thumb.webp`, `${stem}-med.webp`, `${stem}-large.webp`];
      if (names.some((n) => haystack.includes(n) || haystack.includes(encodeURIComponent(n)))) return false;
      return true;
    })
    .map((m) => ({
      id: m.id,
      fileName: m.fileName,
      originalName: m.originalName,
      url: mediaPublicUrl(m.fileName),
    }));

  return { count: items.length, items };
}

/** Most links one scan collects; past this the report is already long enough to act on. */
const MAX_COLLECTED_HREFS = 5000;
/** Most block nodes one scan visits, so damaged stored content cannot keep it busy. */
const MAX_SCANNED_NODES = 100_000;

export function collectInternalHrefs(node: unknown, out: string[]): void {
  // Iterative: stored blocks nested far beyond the validator cap must not overflow.
  // A visited set and node/link caps keep a cyclic or absurdly wide tree finite.
  const stack: unknown[] = [node];
  const seen = new Set<object>();
  let visited = 0;
  while (stack.length > 0) {
    if (out.length >= MAX_COLLECTED_HREFS || visited >= MAX_SCANNED_NODES) return;
    const current = stack.pop();
    if (!current || typeof current !== 'object' || seen.has(current)) continue;
    seen.add(current);
    visited += 1;
    if (Array.isArray(current)) {
      for (let i = current.length - 1; i >= 0; i--) stack.push(current[i]);
      continue;
    }
    const rec = current as Record<string, unknown>;
    const key = rec.type === 'link' ? 'href' : rec.type === 'hero' ? 'ctaUrl' : rec.type === 'button' ? 'url' : null;
    if (key && rec.attrs && typeof rec.attrs === 'object' && !Array.isArray(rec.attrs)) {
      const href = (rec.attrs as Record<string, unknown>)[key];
      if (typeof href === 'string' && href.length <= 4096) out.push(href);
    }
    // Content is pushed first so marks are visited before it, as the recursive walk did.
    if (Array.isArray(rec.content)) stack.push(rec.content);
    if (Array.isArray(rec.marks)) stack.push(rec.marks);
  }
}

// Paths served outside the theme router (see app.ts and the public auth pages).
const SYSTEM_PATHS = new Set(['/search', '/login', '/register', '/account', '/sitemap.xml', '/robots.txt']);
const MAX_SCANNED_POSTS = 2000;

export async function runBrokenInternalLinks(db: MayoDB) {
  const [published, scanned, cpts, allTerms, locales] = await Promise.all([
    execAll(
      db
        .select({ postTypeSlug: posts.postTypeSlug, slug: posts.slug })
        .from(posts)
        .where(eq(posts.status, 'published'))
    ),
    execAll(
      db
        .select({ id: posts.id, title: posts.title, slug: posts.slug, contentBlocks: posts.contentBlocks })
        .from(posts)
        .where(ne(posts.status, 'trash'))
        .orderBy(desc(posts.updatedAt))
        .limit(MAX_SCANNED_POSTS + 1)
    ),
    execAll(db.select({ slug: customPostTypes.slug, hasArchive: customPostTypes.hasArchive }).from(customPostTypes)),
    execAll(db.select({ taxonomySlug: terms.taxonomySlug, slug: terms.slug }).from(terms)),
    getLocaleConfig(db),
  ]);
  const truncated = scanned.length > MAX_SCANNED_POSTS;
  if (truncated) scanned.length = MAX_SCANNED_POSTS;

  // Mirrors services/themes/route-resolver.ts: '/', '/<page-or-post-slug>', '/<archive>',
  // '/category|tag/<slug>' and '/<type>/<slug>', optionally behind a non-default locale prefix.
  const validPaths = new Set<string>(['/', ...SYSTEM_PATHS]);
  for (const cpt of cpts) if (cpt.hasArchive) validPaths.add(`/${cpt.slug}`);
  for (const t of allTerms) {
    if (t.taxonomySlug === 'category') validPaths.add(`/category/${t.slug}`);
    else if (t.taxonomySlug === 'post_tag') validPaths.add(`/tag/${t.slug}`);
  }
  for (const p of published) {
    validPaths.add(`/${p.postTypeSlug}/${p.slug}`);
    if (p.postTypeSlug === 'page' || p.postTypeSlug === 'post') validPaths.add(`/${p.slug}`);
  }
  const prefixLocales = new Set(locales.supportedLocales.filter((l) => l !== locales.defaultLocale));
  const siteOrigin = (() => {
    try {
      return new URL(getEnvConfig().SITE_URL).origin;
    } catch {
      return null;
    }
  })();

  /** Site-relative path for an internal link, or null when the link is external or not a page. */
  const toSitePath = (rawHref: string): string | null => {
    let href = rawHref.trim();
    if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('//')) {
      let url: URL;
      try {
        url = new URL(href, 'http://invalid.local');
      } catch {
        return null;
      }
      if (!siteOrigin || url.origin !== siteOrigin) return null;
      href = url.pathname;
    }
    if (!href.startsWith('/')) return null;
    if (href.startsWith('/uploads/') || href.startsWith('/api/') || href.startsWith('/admin')) return null;
    const segments = (href.split(/[?#]/)[0] ?? '').split('/').filter(Boolean);
    if (segments.length > 0 && prefixLocales.has(segments[0]!)) segments.shift();
    return `/${segments.join('/')}`;
  };

  const broken: Array<{ postId: string; title: string; slug: string; href: string }> = [];
  for (const p of scanned) {
    let blocks: unknown[] = [];
    try {
      blocks = JSON.parse(p.contentBlocks) as unknown[];
    } catch {
      continue;
    }
    const hrefs: string[] = [];
    collectInternalHrefs(blocks, hrefs);
    for (const rawHref of hrefs) {
      const path = toSitePath(rawHref);
      if (path !== null && !validPaths.has(path)) {
        broken.push({ postId: p.id, title: p.title, slug: p.slug, href: rawHref });
      }
    }
  }

  return {
    count: broken.length,
    items: broken,
    scannedPosts: scanned.length,
    truncated,
    ...(truncated ? { note: `Only the ${MAX_SCANNED_POSTS} most recently updated posts were scanned.` } : {}),
  };
}
