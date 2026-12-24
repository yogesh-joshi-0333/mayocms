// Helpers for the Press theme. Themes may import only `mayocms/theme`, `astro` and relative files.
import { ensureContrast, extractPlainText, formatSiteDate, sanitizeHref, type ThemePost, type ThemeSite, type TipTapNode } from 'mayocms/theme';

export type Viewer = { cookie: string | null };

/** The visitor, for members-only content: pass it to getPost/getPosts/search. */
export function viewerOf(request: Request): Viewer {
  return { cookie: request.headers.get('cookie') };
}

/** The post the router resolved (already locked for this viewer; also signed draft previews). */
export interface RoutePost {
  id: string;
  postTypeSlug: string;
  title: string;
  slug: string;
  excerpt: string | null;
  contentBlocks: unknown[];
  authorName: string;
  publishedAt: string | null;
  updatedAt: string;
  seoTitle: string | null;
  seoDescription: string | null;
  ogImage?: string | null;
  featuredImageUrl?: string | null;
  visibility?: 'public' | 'members';
  locked?: boolean;
  customFields?: Record<string, unknown>;
}

export function postUrl(type: string, slug: string): string {
  return type === 'page' ? `/${slug}` : `/${type}/${slug}`;
}

export function fromRoute(dto: RoutePost): ThemePost {
  const locked = dto.locked === true;
  return {
    id: dto.id,
    type: dto.postTypeSlug,
    title: dto.title,
    slug: dto.slug,
    url: postUrl(dto.postTypeSlug, dto.slug),
    excerpt: dto.excerpt,
    html: '',
    publishedAt: dto.publishedAt,
    updatedAt: dto.updatedAt,
    author: dto.authorName,
    seoTitle: dto.seoTitle,
    seoDescription: dto.seoDescription,
    fields: locked ? {} : (dto.customFields ?? {}),
    visibility: dto.visibility ?? 'public',
    featuredImageUrl: dto.featuredImageUrl ?? dto.ogImage ?? null,
    blocks: locked ? [] : ((dto.contentBlocks ?? []) as TipTapNode[]),
    locked,
  };
}

export function signInHref(path: string): string {
  return `/login?next=${encodeURIComponent(path)}`;
}

/** Minutes to read at 220 words per minute (at least 1). */
export function readingMinutes(blocks: TipTapNode[]): number {
  const words = blocks.map((b) => extractPlainText(b)).join(' ').split(/\s+/).filter(Boolean).length;
  return Math.max(1, Math.round(words / 220));
}

/** A date in the site's time zone and date format (Settings → Reading). */
export function siteDate(iso: string | null | undefined, site: Pick<ThemeSite, 'timezone' | 'dateFormat'>): string {
  return iso ? formatSiteDate(iso, site) : '';
}

/** Featured image, or the first image block of the post. */
export function coverOf(post: Pick<ThemePost, 'featuredImageUrl' | 'blocks'>): { src: string; alt: string } | null {
  if (post.featuredImageUrl) {
    const src = sanitizeHref(post.featuredImageUrl);
    return src === '#' ? null : { src, alt: '' };
  }
  const img = post.blocks.find((b) => b.type === 'image' && typeof b.attrs?.src === 'string');
  if (!img) return null;
  const src = sanitizeHref(String(img.attrs?.src));
  return src === '#' ? null : { src, alt: String(img.attrs?.alt ?? '') };
}

/** Post body without its first image (when that image is shown as the cover above the text). */
export function withoutCover(blocks: TipTapNode[], cover: { src: string } | null): TipTapNode[] {
  if (!cover) return blocks;
  const i = blocks.findIndex((b) => b.type === 'image');
  return i >= 0 && blocks[i]?.attrs?.src === cover.src ? blocks.filter((_, n) => n !== i) : blocks;
}

export function initials(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?';
}

/** Mayo's out-of-the-box primary colour: treated as "not chosen", so Press keeps its own crimson. */
const MAYO_DEFAULT_COLOR = '#2563eb';
const CRIMSON = '#b3123a';

/**
 * CSS custom properties for the accent: the site colour (or Press's crimson), adjusted so links and
 * buttons keep 4.5:1 contrast on the light and on the dark background. Every value is #rrggbb from
 * ensureContrast, so it is safe inside a style element.
 */
export function accentTokens(color: string | null | undefined): string {
  const chosen = /^#[0-9a-f]{6}$/i.test(color ?? '') && color!.toLowerCase() !== MAYO_DEFAULT_COLOR ? color! : CRIMSON;
  return [
    `--accent-light:${ensureContrast(chosen, '#ffffff', 4.5)}`,
    `--accent-dark:${ensureContrast(chosen, '#121316', 4.5)}`,
  ].join(';');
}

/** Link for page N of a listing, keeping the other query parameters (e.g. ?q= on search). */
export function pageHref(url: URL, n: number): string {
  const params = new URLSearchParams(url.search);
  if (n <= 1) params.delete('page');
  else params.set('page', String(n));
  const qs = params.toString();
  return url.pathname + (qs ? `?${qs}` : '');
}

/** Up to `n` category sections for the home page: the categories with the most posts (ties by name). */
export function topSections<T extends { count: number; name: string }>(terms: T[], n: number): T[] {
  return [...terms].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)).slice(0, n);
}
