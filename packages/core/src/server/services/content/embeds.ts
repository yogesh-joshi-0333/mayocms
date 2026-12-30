/**
 * @module services/content/embeds.ts
 * @description Third-party embeds (video, maps) in post content. Only a small
 * allow-list of https embed hosts may be framed; watch/share URLs are
 * normalised to the provider's privacy embed URL. Owner default (2026-12-29):
 * click-to-load ON — the page ships a placeholder button and no third-party
 * request happens until the visitor clicks (Admin → Settings → Privacy, with a
 * per-post/page override). The CSP `frame-src` in app.ts uses the same list.
 */

export interface NormalizedEmbed {
  /** The iframe src (always https, always an allow-listed host). */
  url: string;
  host: string;
  provider: 'youtube' | 'vimeo' | 'google-maps' | 'openstreetmap';
}

/** CSP frame-src sources for every host an embed may frame. */
export const EMBED_FRAME_SOURCES = [
  'https://www.youtube-nocookie.com',
  'https://player.vimeo.com',
  'https://www.google.com',
  'https://www.openstreetmap.org',
] as const;

const YOUTUBE_ID = /^[A-Za-z0-9_-]{6,20}$/;
const VIMEO_ID = /^[0-9]{5,15}$/;

/**
 * Turns a pasted watch/share/embed URL into the embed URL Mayo will frame, or
 * null when it is not an allow-listed https embed. Query strings are dropped
 * (except the maps ones, which carry the place), so tracking parameters and
 * surprise parameters never reach the iframe.
 */
export function normalizeEmbedUrl(raw: unknown): NormalizedEmbed | null {
  if (typeof raw !== 'string' || raw.length > 1000) return null;
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.username || u.password) return null;
  const host = u.hostname.toLowerCase();

  if (host === 'youtu.be') {
    const id = u.pathname.slice(1);
    return YOUTUBE_ID.test(id) ? youtube(id) : null;
  }
  if (host === 'www.youtube.com' || host === 'youtube.com' || host === 'www.youtube-nocookie.com' || host === 'youtube-nocookie.com') {
    const watch = u.pathname === '/watch' ? (u.searchParams.get('v') ?? '') : '';
    const embed = u.pathname.match(/^\/(?:embed|shorts|live)\/([^/]+)$/)?.[1] ?? '';
    const id = watch || embed;
    return YOUTUBE_ID.test(id) ? youtube(id) : null;
  }
  if (host === 'vimeo.com' || host === 'www.vimeo.com') {
    const id = u.pathname.match(/^\/([0-9]+)$/)?.[1] ?? '';
    return VIMEO_ID.test(id) ? vimeo(id) : null;
  }
  if (host === 'player.vimeo.com') {
    const id = u.pathname.match(/^\/video\/([0-9]+)$/)?.[1] ?? '';
    return VIMEO_ID.test(id) ? vimeo(id) : null;
  }
  if (host === 'www.google.com' && u.pathname === '/maps/embed') {
    const pb = u.searchParams.get('pb') ?? '';
    if (!/^[A-Za-z0-9!._~%-]+$/.test(pb) || pb.length > 2000) return null;
    return { url: `https://www.google.com/maps/embed?pb=${encodeURIComponent(pb)}`, host, provider: 'google-maps' };
  }
  if (host === 'www.openstreetmap.org' && u.pathname === '/export/embed.html') {
    const bbox = u.searchParams.get('bbox') ?? '';
    if (!/^-?[0-9.]+,-?[0-9.]+,-?[0-9.]+,-?[0-9.]+$/.test(bbox)) return null;
    const marker = u.searchParams.get('marker') ?? '';
    const markerPart = /^-?[0-9.]+,-?[0-9.]+$/.test(marker) ? `&marker=${encodeURIComponent(marker)}` : '';
    return {
      url: `https://www.openstreetmap.org/export/embed.html?bbox=${encodeURIComponent(bbox)}&layer=mapnik${markerPart}`,
      host,
      provider: 'openstreetmap',
    };
  }
  return null;
}

function youtube(id: string): NormalizedEmbed {
  return { url: `https://www.youtube-nocookie.com/embed/${id}`, host: 'www.youtube-nocookie.com', provider: 'youtube' };
}
function vimeo(id: string): NormalizedEmbed {
  return { url: `https://player.vimeo.com/video/${id}`, host: 'player.vimeo.com', provider: 'vimeo' };
}

/** Global setting value (`embeds_click_to_load`): ON unless explicitly saved off. */
export function parseEmbedsClickToLoad(value: string | undefined | null): boolean {
  return value !== 'false';
}

/** A post/page override (null/undefined = inherit) wins over the global setting. */
export function resolveEmbedsClickToLoad(global: boolean, override: boolean | null | undefined): boolean {
  return override ?? global;
}

const escapeAttr = (v: string): string =>
  v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * Renders one embed block. Click-to-load: a placeholder with a real button and
 * a plain link (works without JavaScript; parts.js swaps in the iframe on
 * click). Direct: a sandboxed, lazy iframe. A non-allow-listed URL renders
 * nothing — content can never frame an arbitrary site.
 */
export function renderEmbedHtml(attrs: { url?: unknown; title?: unknown } | undefined, clickToLoad: boolean): string {
  const embed = normalizeEmbedUrl(attrs?.url);
  if (!embed) return '';
  const title = (typeof attrs?.title === 'string' && attrs.title.trim() ? attrs.title.trim() : `Embedded content from ${embed.host}`).slice(0, 200);
  if (clickToLoad) {
    return (
      `<div class="mayo-embed" data-mayo-embed="${escapeAttr(embed.url)}" data-mayo-embed-title="${escapeAttr(title)}">` +
      `<button type="button" class="mayo-embed-load">Load embedded content from ${escapeAttr(embed.host)}</button> ` +
      `<a href="${escapeAttr(embed.url)}" rel="noopener noreferrer" target="_blank">${escapeAttr(title)}</a></div>`
    );
  }
  return (
    `<div class="mayo-embed"><iframe src="${escapeAttr(embed.url)}" title="${escapeAttr(title)}" ` +
    'loading="lazy" referrerpolicy="strict-origin-when-cross-origin" ' +
    'sandbox="allow-scripts allow-same-origin allow-presentation allow-popups" ' +
    'allow="accelerometer; autoplay; encrypted-media; picture-in-picture" allowfullscreen></iframe></div>'
  );
}
