import { join } from 'node:path';
import { getSiteDir } from './config/paths.js';
import { getDatabase } from './db/client.js';
import { getLocaleConfig } from './services/content/i18n-service.js';
import {
  getApprovedCommentsForPost,
  getPublicNavigation,
  getPublicSiteSettings,
  getPublishedPostBySlug,
  getPublishedPosts,
  getPublishedPostsByTerm,
  searchPublishedPosts,
  type PublicCommentDTO,
  type PublicNavLink,
  type PublicPostDTO,
} from './services/content/public-content-service.js';
import { blocksToHtml, type TipTapNode } from './services/content/tiptap-html.js';
import { sanitizePluginHtml } from './services/content/html-sanitizer.js';
import { pluginEngine } from './services/plugins/plugin-engine.js';
import { resolveRoute, type ThemeRoute } from './services/themes/route-resolver.js';
import type { TemplateRouteKind } from './services/themes/template-hierarchy.js';

export type { ThemeRoute, TemplateRouteKind };

export interface ThemeSite {
  title: string;
  tagline: string;
  brandName: string;
  color: string;
  logoUrl: string;
  locale: string;
}

export type ThemeMenuItem = PublicNavLink;

export interface ThemePost {
  id: string;
  type: string;
  title: string;
  slug: string;
  url: string;
  excerpt: string | null;
  html: string;
  publishedAt: string | null;
  updatedAt: string;
  author: string;
  seoTitle: string | null;
  seoDescription: string | null;
  fields: Record<string, unknown>;
}

export type ThemeComment = PublicCommentDTO;

export interface GetPostsQuery {
  type?: string;
  limit?: number;
  offset?: number;
  term?: { taxonomy: 'category' | 'post_tag'; slug: string };
}

function clampLimit(limit?: number, fallback = 20): number {
  const n = typeof limit === 'number' && Number.isFinite(limit) ? Math.floor(limit) : fallback;
  return Math.min(Math.max(n, 1), 100);
}

function clampOffset(offset?: number): number {
  const n = typeof offset === 'number' && Number.isFinite(offset) ? Math.floor(offset) : 0;
  return Math.max(n, 0);
}

async function toThemePost(dto: PublicPostDTO): Promise<ThemePost> {
  const filtered = await pluginEngine.filters.apply('the_content', dto.contentBlocks, { post: dto });
  const rawHtml =
    typeof filtered === 'string'
      ? filtered
      : blocksToHtml((Array.isArray(filtered) ? filtered : dto.contentBlocks) as TipTapNode[]);

  return {
    id: dto.id,
    type: dto.postTypeSlug,
    title: dto.title,
    slug: dto.slug,
    url: dto.postTypeSlug === 'page' ? `/${dto.slug}` : `/${dto.postTypeSlug}/${dto.slug}`,
    excerpt: dto.excerpt,
    html: sanitizePluginHtml(rawHtml),
    publishedAt: dto.publishedAt,
    updatedAt: dto.updatedAt,
    author: dto.authorName,
    seoTitle: dto.seoTitle,
    seoDescription: dto.seoDescription,
    fields: dto.customFields,
  };
}

export async function getSite(): Promise<ThemeSite> {
  const settings = await getPublicSiteSettings();
  const dbPath = process.env.DATABASE_PATH ?? join(getSiteDir(), 'data', 'mayo.db');
  const { db } = getDatabase(dbPath);
  const localeConfig = await getLocaleConfig(db);

  return {
    title: settings.siteTitle,
    tagline: settings.siteTagline,
    brandName: settings.brandName,
    color: settings.primaryColor,
    logoUrl: settings.logoUrl,
    locale: localeConfig.defaultLocale,
  };
}

export async function getMenu(location: 'header' | 'footer' = 'header'): Promise<ThemeMenuItem[]> {
  return getPublicNavigation(location);
}

export async function getPosts(q?: GetPostsQuery): Promise<ThemePost[]> {
  const limit = clampLimit(q?.limit, 20);
  const offset = clampOffset(q?.offset);

  if (q?.term) {
    const res = await getPublishedPostsByTerm(q.term.taxonomy, q.term.slug);
    const items = q.type ? res.items.filter((item) => item.postTypeSlug === q.type) : res.items;
    return Promise.all(items.slice(offset, offset + limit).map(toThemePost));
  }

  const items = await getPublishedPosts(q?.type, offset + limit);
  return Promise.all(items.slice(offset, offset + limit).map(toThemePost));
}

export async function getPost(type: string, slug: string): Promise<ThemePost | null> {
  const dto = await getPublishedPostBySlug(type, slug);
  return dto ? toThemePost(dto) : null;
}

export async function search(query: string, limit?: number): Promise<ThemePost[]> {
  const capped = clampLimit(limit, 20);
  const items = await searchPublishedPosts(query);
  return Promise.all(items.slice(0, capped).map(toThemePost));
}

export async function getComments(postId: string): Promise<ThemeComment[]> {
  return getApprovedCommentsForPost(postId);
}

export { resolveRoute };

export function renderContent(post: ThemePost): string {
  return sanitizePluginHtml(post.html ?? '');
}
