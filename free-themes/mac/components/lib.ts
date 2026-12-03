// Helpers for the MAC theme. Themes may import only `mayocms/theme`, `astro` and relative files.
import { ensureContrast, extractPlainText, getPost, readableTextColor, sanitizeHref, type ModelRecord, type ThemePost, type TipTapNode } from 'mayocms/theme';

export type Viewer = { cookie: string | null };

/** The visitor, for members-only content: pass it to getPost/getPosts/search/getModelRecords. */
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

export function fromRoute(dto: RoutePost): ThemePost {
  const locked = dto.locked === true;
  return {
    id: dto.id,
    type: dto.postTypeSlug,
    title: dto.title,
    slug: dto.slug,
    url: dto.postTypeSlug === 'page' ? `/${dto.slug}` : `/${dto.postTypeSlug}/${dto.slug}`,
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
    blocks: locked ? [] : (dto.contentBlocks as TipTapNode[]),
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

export function formatDate(iso: string | null | undefined, locale = 'en'): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  try {
    return d.toLocaleDateString(locale, { year: 'numeric', month: 'long', day: 'numeric' });
  } catch {
    return d.toISOString().slice(0, 10);
  }
}

/** Featured image, or the first image block of the post. */
export function coverOf(post: Pick<ThemePost, 'featuredImageUrl' | 'blocks'>): { src: string; alt: string } | null {
  if (post.featuredImageUrl) return { src: post.featuredImageUrl, alt: '' };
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

/** First non-empty value of a Model Builder record (or custom-field map) among `names`. */
export function field(record: ModelRecord | Record<string, unknown>, ...names: string[]): string {
  for (const name of names) {
    const v = (record as Record<string, unknown>)[name];
    if (v !== null && v !== undefined && typeof v !== 'object' && String(v).trim() !== '') return String(v);
  }
  return '';
}

/** Current page number from ?page=N (1-based). */
export function pageOf(url: URL): number {
  const n = Number(url.searchParams.get('page'));
  return Number.isInteger(n) && n > 1 ? Math.min(n, 1000) : 1;
}

export function initials(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?';
}

/** Mayo's out-of-the-box primary colour: treated as "not chosen", so MAC keeps its lime. */
const MAYO_DEFAULT_COLOR = '#2563eb';
const LIME = { primary: '#99ea48', light: '#bae289', dark: '#99cf63', darker: '#77b248' };
const NIGHT = '#03070a';

/**
 * CSS custom properties for the accent. The template's lime is the fallback; a site colour
 * replaces it, with lighter/darker shades mixed from it and text colours picked for contrast.
 * Every value is #rrggbb from ensureContrast/readableTextColor or a fixed string, so it is safe in CSS.
 */
export function accentTokens(color: string | null | undefined): string {
  const custom = /^#[0-9a-f]{6}$/i.test(color ?? '') && color!.toLowerCase() !== MAYO_DEFAULT_COLOR;
  const primary = custom ? ensureContrast(color, '#ffffff', 1) : LIME.primary;
  const tokens = custom
    ? [
        `--color-primary:${primary}`,
        `--color-primary-light:color-mix(in srgb, ${primary} 55%, #fff)`,
        `--color-primary-dark:color-mix(in srgb, ${primary} 80%, #fff)`,
        `--color-primary-darker:${primary}`,
      ]
    : [];
  return [
    ...tokens,
    `--mac-on-primary:${readableTextColor(primary) === '#ffffff' ? '#ffffff' : '#010205'}`,
    // Accent used as text on the dark panels (large display text and icons: 3:1).
    `--mac-primary-on-dark:${ensureContrast(primary, NIGHT, 3)}`,
    // Accent used for small text and underlines on the light and dark page backgrounds.
    `--mac-accent-ink:${ensureContrast(primary, '#f4f4f4', 4.5)}`,
    `--mac-accent-ink-dark:${ensureContrast(primary, '#0d0f12', 4.5)}`,
  ].join(';');
}

/** Where "Get started" buttons go: the page `contact` when the site has one, else nowhere (hidden). */
export async function contactHref(): Promise<string | null> {
  return (await getPost('page', 'contact')) ? '/contact' : null;
}
