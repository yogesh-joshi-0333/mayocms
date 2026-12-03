// Shared helpers for the first-party premium themes. Copied into each theme as components/shared/
// by `npm run themes:pack`; only `mayocms/theme` and relative imports are allowed in themes.
import { extractPlainText, sanitizeHref, type ModelRecord, type ThemePost, type TipTapNode } from 'mayocms/theme';

export type Viewer = { cookie: string | null };

/** The visitor, for members-only content: pass it to getPost/getPosts/search. */
export function viewerOf(request: Request): Viewer {
  return { cookie: request.headers.get('cookie') };
}

/** The post the router resolved (already locked for this viewer; also signed draft previews), as a ThemePost. */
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

/** Post body without its first image (when that image is used as the cover above the title). */
export function withoutCover(blocks: TipTapNode[], cover: { src: string } | null): TipTapNode[] {
  if (!cover) return blocks;
  const i = blocks.findIndex((b) => b.type === 'image');
  return i >= 0 && blocks[i]?.attrs?.src === cover.src ? blocks.filter((_, n) => n !== i) : blocks;
}

export function initials(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?';
}

/** First non-empty text value of a Model Builder record among `names`. */
export function field(record: ModelRecord, ...names: string[]): string {
  for (const name of names) {
    const v = (record as Record<string, unknown>)[name];
    if (v !== null && v !== undefined && String(v).trim() !== '') return String(v);
  }
  return '';
}

/** Lines of a text field, or the items of a JSON array field. */
export function listField(record: ModelRecord, name: string): string[] {
  const v = (record as Record<string, unknown>)[name];
  if (Array.isArray(v)) return v.map(String).filter(Boolean);
  return typeof v === 'string' ? v.split(/\r?\n|;/).map((s) => s.trim()).filter(Boolean) : [];
}

export function safeHref(raw: string): string {
  return sanitizeHref(raw);
}

/** Current page number from ?page=N (1-based). */
export function pageOf(url: URL): number {
  const n = Number(url.searchParams.get('page'));
  return Number.isInteger(n) && n > 1 ? Math.min(n, 1000) : 1;
}
