/**
 * @module theme-api.ts
 * @description Public read-only data API for Astro themes (`mayocms/theme`).
 * Themes share this module with the running server, so they use the same database.
 */

import { join } from 'node:path';
import { getDatabase } from './db/client.js';
import { getSiteDir } from './config/paths.js';
import { getLocaleConfig } from './services/content/i18n-service.js';
import { sanitizePluginHtml } from './services/content/html-sanitizer.js';
import { buildSeoHeadHtml } from './services/content/seo-meta.js';
import { blocksToHtml } from './services/content/tiptap-html.js';
import {
  getApprovedCommentsForPost,
  getPublicNavigation,
  getPublicSiteSettings,
  getPublishedPostBySlug,
  getPublishedPosts,
  getPublishedPostsByTerm,
  searchPublishedPosts,
  type PublicNavLink,
  type PublicPostDTO,
} from './services/content/public-content-service.js';
import { pluginEngine } from './services/plugins/plugin-engine.js';
import { resolveRoute, type ThemeRoute } from './services/themes/route-resolver.js';
import { getTemplateCandidates, type TemplateRouteKind } from './services/themes/template-hierarchy.js';

export { resolveRoute, getTemplateCandidates };
export type { ThemeRoute, TemplateRouteKind };

export interface ThemeSite {
  title: string;
  tagline: string;
  brandName: string;
  color: string;
  logoUrl: string;
  locale: string;
}

export interface ThemeMenuItem {
  label: string;
  href: string;
  children?: ThemeMenuItem[];
}

export interface ThemePost {
  id: string;
  type: string;
  title: string;
  slug: string;
  url: string;
  excerpt: string;
  html: string;
  publishedAt: string | null;
  updatedAt: string;
  author: string;
  seoTitle: string | null;
  seoDescription: string | null;
  fields: Record<string, unknown>;
}

export interface ThemeComment {
  id: string;
  authorName: string;
  content: string;
  createdAt: string;
}

export interface ThemePostQuery {
  type?: string;
  limit?: number;
  offset?: number;
  term?: { taxonomy: 'category' | 'post_tag'; slug: string };
}

function clampLimit(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) return 20;
  return Math.min(100, Math.max(1, Math.floor(limit)));
}

function clampOffset(offset: number | undefined): number {
  if (offset === undefined || !Number.isFinite(offset)) return 0;
  return Math.max(0, Math.floor(offset));
}

function permalink(type: string, slug: string): string {
  return type === 'page' ? `/${slug}` : `/${type}/${slug}`;
}

async function htmlFor(post: PublicPostDTO): Promise<string> {
  const rendered = blocksToHtml(post.contentBlocks as Parameters<typeof blocksToHtml>[0]);
  const filtered = await pluginEngine.filters.apply('the_content', rendered, { post });
  return sanitizePluginHtml(typeof filtered === 'string' ? filtered : rendered);
}

async function toThemePost(post: PublicPostDTO): Promise<ThemePost> {
  return {
    id: post.id,
    type: post.postTypeSlug,
    title: post.title,
    slug: post.slug,
    url: permalink(post.postTypeSlug, post.slug),
    excerpt: post.excerpt ?? '',
    html: await htmlFor(post),
    publishedAt: post.publishedAt,
    updatedAt: post.updatedAt,
    author: post.authorName,
    seoTitle: post.seoTitle,
    seoDescription: post.seoDescription,
    fields: post.customFields,
  };
}

export async function getSite(): Promise<ThemeSite> {
  const settings = await getPublicSiteSettings();
  const dbPath = process.env.DATABASE_PATH ?? join(getSiteDir(), 'data', 'mayo.db');
  const { db } = getDatabase(dbPath);
  const locale = (await getLocaleConfig(db)).defaultLocale;
  return {
    title: settings.siteTitle,
    tagline: settings.siteTagline,
    brandName: settings.brandName,
    color: settings.primaryColor,
    logoUrl: settings.logoUrl,
    locale,
  };
}

function mapMenu(items: PublicNavLink[]): ThemeMenuItem[] {
  return items.map((item) => ({
    label: item.label,
    href: item.href,
    ...(item.children && item.children.length > 0 ? { children: mapMenu(item.children) } : {}),
  }));
}

export async function getMenu(location: 'header' | 'footer' = 'header'): Promise<ThemeMenuItem[]> {
  return mapMenu(await getPublicNavigation(location));
}

export async function getPosts(q: ThemePostQuery = {}): Promise<ThemePost[]> {
  const limit = clampLimit(q.limit);
  const offset = clampOffset(q.offset);
  const rows = q.term
    ? (await getPublishedPostsByTerm(q.term.taxonomy, q.term.slug)).items.slice(offset, offset + limit)
    : await getPublishedPosts(q.type, limit, offset);
  return Promise.all(rows.map((row) => toThemePost(row)));
}

export async function getPost(type: string, slug: string): Promise<ThemePost | null> {
  const post = await getPublishedPostBySlug(type, slug);
  return post ? toThemePost(post) : null;
}

export async function search(query: string, limit?: number): Promise<ThemePost[]> {
  const rows = (await searchPublishedPosts(query)).slice(0, clampLimit(limit));
  return Promise.all(rows.map((row) => toThemePost(row)));
}

export async function getComments(postId: string): Promise<ThemeComment[]> {
  const rows = await getApprovedCommentsForPost(postId);
  return rows.map((row) => ({
    id: row.id,
    authorName: row.authorName,
    content: row.content,
    createdAt: row.createdAt,
  }));
}

/** Sanitises theme HTML. Async filters already ran when the post was loaded. */
export function renderContent(post: ThemePost): string {
  return sanitizePluginHtml(post.html);
}

export async function renderHeadTags(input: {
  title?: string;
  description?: string;
  url: string;
  type?: 'website' | 'article';
  publishedAt?: string | null;
  authorName?: string;
}): Promise<string> {
  const site = await getSite();
  const seo = buildSeoHeadHtml({
    title: input.title || site.title,
    description: input.description || site.tagline,
    siteTitle: site.title,
    url: input.url,
    type: input.type,
    publishedAt: input.publishedAt,
    authorName: input.authorName,
  });
  let path = '/';
  try {
    path = new URL(input.url, 'http://localhost').pathname;
  } catch {
    path = '/';
  }
  const extra = await pluginEngine.filters.apply('wp_head', '', { path });
  const head = typeof extra === 'string' ? sanitizePluginHtml(extra) : '';
  return head ? `${seo}\n${head}` : seo;
}

export async function renderFooterTags(): Promise<string> {
  const extra = await pluginEngine.filters.apply('wp_footer', '', { path: '/' });
  return typeof extra === 'string' ? sanitizePluginHtml(extra) : '';
}
