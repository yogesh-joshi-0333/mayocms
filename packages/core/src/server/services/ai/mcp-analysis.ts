import { eq, ne } from 'drizzle-orm';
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
    ),
  ]);

  const missingSeoTitle = nonTrashedPosts
    .filter((p) => !p.seoTitle || !p.seoTitle.trim())
    .map((p) => ({ id: p.id, postType: p.postTypeSlug, slug: p.slug, title: p.title }));

  const missingSeoDescription = nonTrashedPosts
    .filter((p) => !p.seoDescription || !p.seoDescription.trim())
    .map((p) => ({ id: p.id, postType: p.postTypeSlug, slug: p.slug, title: p.title }));

  const byTitle = new Map<string, string[]>();
  for (const p of nonTrashedPosts) {
    const key = p.title.trim();
    const list = byTitle.get(key) ?? [];
    list.push(p.id);
    byTitle.set(key, list);
  }
  const duplicateTitles = Array.from(byTitle.entries())
    .filter(([, ids]) => ids.length > 1)
    .map(([title, postIds]) => ({ title, postIds }));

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
    execAll(db.select().from(mediaAssets)),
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
      return true;
    })
    .map((m) => ({
      id: m.id,
      fileName: m.fileName,
      originalName: m.originalName,
      url: `/uploads/${m.fileName}`,
    }));

  return { count: items.length, items };
}

function collectInternalHrefs(node: unknown, out: string[]): void {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) collectInternalHrefs(item, out);
    return;
  }
  const rec = node as Record<string, unknown>;
  if (rec.type === 'link' && rec.attrs && typeof rec.attrs === 'object') {
    const href = (rec.attrs as Record<string, unknown>).href;
    if (typeof href === 'string') out.push(href);
  }
  if (rec.type === 'hero' && rec.attrs && typeof rec.attrs === 'object') {
    const href = (rec.attrs as Record<string, unknown>).ctaUrl;
    if (typeof href === 'string') out.push(href);
  }
  if (rec.type === 'button' && rec.attrs && typeof rec.attrs === 'object') {
    const href = (rec.attrs as Record<string, unknown>).url;
    if (typeof href === 'string') out.push(href);
  }
  if (Array.isArray(rec.marks)) collectInternalHrefs(rec.marks, out);
  if (Array.isArray(rec.content)) collectInternalHrefs(rec.content, out);
}

const SYSTEM_PATHS = new Set(['/', '/search', '/login', '/register', '/account']);

export async function runBrokenInternalLinks(db: MayoDB) {
  const [allPosts, cpts, allTerms, locales] = await Promise.all([
    execAll(
      db
        .select({
          id: posts.id,
          postTypeSlug: posts.postTypeSlug,
          title: posts.title,
          slug: posts.slug,
          status: posts.status,
          locale: posts.locale,
          contentBlocks: posts.contentBlocks,
        })
        .from(posts)
        .where(ne(posts.status, 'trash'))
    ),
    execAll(db.select({ slug: customPostTypes.slug, hasArchive: customPostTypes.hasArchive }).from(customPostTypes)),
    execAll(db.select({ taxonomySlug: terms.taxonomySlug, slug: terms.slug }).from(terms)),
    getLocaleConfig(db),
  ]);

  const validPaths = new Set<string>(SYSTEM_PATHS);
  for (const cpt of cpts) {
    if (cpt.hasArchive) validPaths.add(`/${cpt.slug}`);
  }
  for (const t of allTerms) {
    if (t.taxonomySlug === 'category') validPaths.add(`/category/${t.slug}`);
    else if (t.taxonomySlug === 'post_tag') validPaths.add(`/tag/${t.slug}`);
  }
  for (const p of allPosts) {
    if (p.status !== 'published') continue;
    const basePath = p.postTypeSlug === 'page' ? `/${p.slug}` : `/${p.postTypeSlug}/${p.slug}`;
    if (p.locale && p.locale !== locales.defaultLocale) {
      validPaths.add(`/${p.locale}${basePath}`);
    } else {
      validPaths.add(basePath);
    }
  }

  const broken: Array<{ postId: string; title: string; slug: string; href: string }> = [];
  for (const p of allPosts) {
    let blocks: unknown[] = [];
    try {
      blocks = JSON.parse(p.contentBlocks) as unknown[];
    } catch {
      continue;
    }
    const hrefs: string[] = [];
    collectInternalHrefs(blocks, hrefs);
    for (const rawHref of hrefs) {
      if (!rawHref.startsWith('/') || rawHref.startsWith('//')) continue;
      if (
        rawHref.startsWith('/uploads/') ||
        rawHref.startsWith('/api/') ||
        rawHref.startsWith('/admin') ||
        rawHref === '#'
      ) {
        continue;
      }
      const cleanPath = (rawHref.split(/[?#]/)[0] ?? '/').replace(/\/+$/, '') || '/';
      if (!validPaths.has(cleanPath)) {
        broken.push({ postId: p.id, title: p.title, slug: p.slug, href: rawHref });
      }
    }
  }

  return { count: broken.length, items: broken };
}
