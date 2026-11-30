/**
 * @module services/themes/route-resolver.ts
 * @description Public URL → template route. Shared by the built-in Astro pages and Astro themes.
 */

import { join } from 'node:path';
import { getDatabase } from '../../db/client.js';
import { getSiteDir } from '../../config/paths.js';
import {
  getArchivePostType,
  getPostForPreview,
  getPublishedPostBySlug,
  getPublishedPosts,
  getPublishedPostsByTerm,
  searchPublishedPosts,
  type PublicPostDTO,
} from '../content/public-content-service.js';
import { getLocaleConfig } from '../content/i18n-service.js';
import { verifyPreviewToken } from '../content/preview-service.js';
import type { TemplateRouteKind } from './template-hierarchy.js';

export interface ThemeRoute {
  kind: TemplateRouteKind;
  slugOrType?: string;
  status: 200 | 404;
  locale: string;
  post?: PublicPostDTO;
  posts?: PublicPostDTO[];
  archive?: { slug: string; pluralName: string; description: string | null };
  term?: { taxonomy: string; slug: string; name: string };
  query?: string;
  preview?: boolean;
}

function notFound(locale: string, preview = false): ThemeRoute {
  return { kind: '404', status: 404, locale, ...(preview ? { preview: true } : {}) };
}

export async function resolveRoute(url: URL): Promise<ThemeRoute> {
  const dbPath = process.env.DATABASE_PATH ?? join(getSiteDir(), 'data', 'mayo.db');
  const { db } = getDatabase(dbPath);
  const localeConfig = await getLocaleConfig(db);
  const rawSegments = url.pathname.split('/').filter(Boolean);

  let locale = localeConfig.defaultLocale;
  let segments = rawSegments;
  if (
    rawSegments.length >= 1 &&
    localeConfig.supportedLocales.includes(rawSegments[0]!) &&
    rawSegments[0] !== localeConfig.defaultLocale
  ) {
    locale = rawSegments[0]!;
    segments = rawSegments.slice(1);
  }

  if (segments.length === 0) {
    return {
      kind: 'index',
      status: 200,
      locale,
      posts: await getPublishedPosts(undefined, 12),
    };
  }

  if (segments.length === 1 && segments[0] === '__preview') {
    const previewId = await verifyPreviewToken(db, url.searchParams.get('token') ?? '');
    const post = previewId ? await getPostForPreview(previewId) : null;
    if (!post) return notFound(locale, true);
    const isPage = post.postTypeSlug === 'page';
    return {
      kind: isPage ? 'page' : 'single',
      slugOrType: isPage ? post.slug : post.postTypeSlug,
      status: 200,
      locale,
      post,
      preview: true,
    };
  }

  if (segments.length === 1 && segments[0] === 'search') {
    const query = url.searchParams.get('q') ?? '';
    return {
      kind: 'search',
      status: 200,
      locale,
      query,
      posts: await searchPublishedPosts(query),
    };
  }

  if (segments.length === 1) {
    const seg = segments[0]!;
    const page = await getPublishedPostBySlug('page', seg);
    if (page) return { kind: 'page', slugOrType: page.slug, status: 200, locale, post: page };
    const post = await getPublishedPostBySlug('post', seg);
    if (post) return { kind: 'single', slugOrType: post.postTypeSlug, status: 200, locale, post };
    const archive = await getArchivePostType(seg);
    if (archive) {
      return {
        kind: 'archive',
        slugOrType: archive.slug,
        status: 200,
        locale,
        archive,
        posts: await getPublishedPosts(archive.slug, 50),
      };
    }
    return notFound(locale);
  }

  if (segments.length === 2 && (segments[0] === 'category' || segments[0] === 'tag')) {
    const taxonomy = segments[0] === 'category' ? 'category' : 'post_tag';
    const slug = segments[1]!;
    const res = await getPublishedPostsByTerm(taxonomy, slug);
    if (!res.term) return notFound(locale);
    const kind = segments[0] === 'category' ? 'category' : 'tag';
    return {
      kind,
      slugOrType: slug,
      status: 200,
      locale,
      posts: res.items,
      archive: {
        slug: segments[0]!,
        pluralName: `${segments[0] === 'category' ? 'Category' : 'Tag'}: ${res.term.name}`,
        description: res.term.description,
      },
      term: { taxonomy, slug: res.term.slug, name: res.term.name },
    };
  }

  if (segments.length === 2) {
    const post = await getPublishedPostBySlug(segments[0]!, segments[1]!);
    if (!post) return notFound(locale);
    return { kind: 'single', slugOrType: post.postTypeSlug, status: 200, locale, post };
  }

  return notFound(locale);
}
