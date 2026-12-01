import { join } from 'node:path';
import { getSiteDir } from '../../config/paths.js';
import { getDatabase } from '../../db/client.js';
import {
  getArchivePostType,
  getPostForPreview,
  getPublishedPostBySlug,
  getPublishedPosts,
  getPublishedPostsByTerm,
  searchPublishedPosts,
  type PublicPostDTO,
} from '../content/public-content-service.js';
import { verifyPreviewToken } from '../content/preview-service.js';
import { getLocaleConfig } from '../content/i18n-service.js';
import type { TemplateRouteKind } from './template-hierarchy.js';

export type ThemeRoute = {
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
};

export async function resolveRoute(url: URL): Promise<ThemeRoute> {
  const rawSegments = url.pathname.split('/').filter(Boolean);
  const dbPath = process.env.DATABASE_PATH ?? join(getSiteDir(), 'data', 'mayo.db');
  const { db } = getDatabase(dbPath);
  const localeConfig = await getLocaleConfig(db);

  let activeLocale = localeConfig.defaultLocale;
  let segments = rawSegments;
  if (
    rawSegments.length >= 1 &&
    localeConfig.supportedLocales.includes(rawSegments[0]!) &&
    rawSegments[0] !== localeConfig.defaultLocale
  ) {
    activeLocale = rawSegments[0]!;
    segments = rawSegments.slice(1);
  }

  if (segments.length === 0) {
    const posts = await getPublishedPosts(undefined, 12);
    return {
      kind: 'index',
      status: 200,
      locale: activeLocale,
      posts,
    };
  }

  if (segments.length === 1 && segments[0] === '__preview') {
    const previewId = await verifyPreviewToken(db, url.searchParams.get('token') ?? '');
    const post = previewId ? await getPostForPreview(previewId) : null;
    if (!post) {
      return {
        kind: '404',
        status: 404,
        locale: activeLocale,
        preview: true,
      };
    }
    return {
      kind: post.postTypeSlug === 'page' ? 'page' : 'single',
      slugOrType: post.postTypeSlug === 'page' ? post.slug : post.postTypeSlug,
      status: 200,
      locale: activeLocale,
      post,
      preview: true,
    };
  }

  if (segments.length === 1 && segments[0] === 'search') {
    const query = url.searchParams.get('q') ?? '';
    const posts = await searchPublishedPosts(query);
    return {
      kind: 'search',
      status: 200,
      locale: activeLocale,
      query,
      posts,
    };
  }

  if (segments.length === 1) {
    const seg = segments[0]!;
    const pagePost = await getPublishedPostBySlug('page', seg);
    if (pagePost) {
      return {
        kind: 'page',
        slugOrType: pagePost.slug,
        status: 200,
        locale: activeLocale,
        post: pagePost,
      };
    }
    const postItem = await getPublishedPostBySlug('post', seg);
    if (postItem) {
      return {
        kind: 'single',
        slugOrType: postItem.postTypeSlug,
        status: 200,
        locale: activeLocale,
        post: postItem,
      };
    }
    const archiveInfo = await getArchivePostType(seg);
    if (archiveInfo) {
      const posts = await getPublishedPosts(archiveInfo.slug, 50);
      return {
        kind: 'archive',
        slugOrType: archiveInfo.slug,
        status: 200,
        locale: activeLocale,
        archive: archiveInfo,
        posts,
      };
    }
  } else if (segments.length === 2 && (segments[0] === 'category' || segments[0] === 'tag')) {
    const taxSlug = segments[0] === 'category' ? 'category' : 'post_tag';
    const res = await getPublishedPostsByTerm(taxSlug, segments[1]!);
    if (res.term) {
      return {
        kind: segments[0],
        slugOrType: segments[1]!,
        status: 200,
        locale: activeLocale,
        term: {
          taxonomy: taxSlug,
          slug: res.term.slug,
          name: res.term.name,
        },
        archive: {
          slug: segments[0],
          pluralName: `${segments[0] === 'category' ? 'Category' : 'Tag'}: ${res.term.name}`,
          description: res.term.description,
        },
        posts: res.items,
      };
    }
  } else if (segments.length === 2) {
    const [postTypeSlug, itemSlug] = segments;
    const singlePost = await getPublishedPostBySlug(postTypeSlug!, itemSlug!);
    if (singlePost) {
      return {
        kind: singlePost.postTypeSlug === 'page' ? 'page' : 'single',
        slugOrType: singlePost.postTypeSlug === 'page' ? singlePost.slug : singlePost.postTypeSlug,
        status: 200,
        locale: activeLocale,
        post: singlePost,
      };
    }
  }

  return {
    kind: '404',
    status: 404,
    locale: activeLocale,
  };
}
