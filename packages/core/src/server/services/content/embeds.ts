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
  provider: 'youtube' | 'vimeo' | 'spotify' | 'google-maps' | 'openstreetmap';
}

/** CSP frame-src sources for every host an embed may frame. */
export const EMBED_FRAME_SOURCES = [
  'https://www.youtube-nocookie.com',
  'https://player.vimeo.com',
  'https://www.google.com',
  'https://www.openstreetmap.org',
  'https://open.spotify.com',
] as const;

const YOUTUBE_ID = /^[A-Za-z0-9_-]{6,20}$/;
const VIMEO_ID = /^[0-9]{5,15}$/;
/** Unlisted-video hash: vimeo.com/<id>/<hash> or player.vimeo.com/video/<id>?h=<hash>. */
const VIMEO_HASH = /^[A-Za-z0-9]{6,32}$/;
const SPOTIFY_ID = /^[A-Za-z0-9]{10,30}$/;
const SPOTIFY_KINDS = new Set(['track', 'album', 'playlist', 'episode', 'show', 'artist']);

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
    return YOUTUBE_ID.test(id) ? youtube(id, youtubeStartSeconds(u)) : null;
  }
  if (['www.youtube.com', 'youtube.com', 'm.youtube.com', 'music.youtube.com', 'www.youtube-nocookie.com', 'youtube-nocookie.com'].includes(host)) {
    const watch = u.pathname === '/watch' ? (u.searchParams.get('v') ?? '') : '';
    const embed = u.pathname.match(/^\/(?:embed|shorts|live)\/([^/]+)$/)?.[1] ?? '';
    const id = watch || embed;
    return YOUTUBE_ID.test(id) ? youtube(id, youtubeStartSeconds(u)) : null;
  }
  if (host === 'vimeo.com' || host === 'www.vimeo.com') {
    const m = u.pathname.match(/^\/([0-9]+)(?:\/([^/]+))?$/);
    const id = m?.[1] ?? '';
    const hash = m?.[2] ?? u.searchParams.get('h') ?? '';
    if (!VIMEO_ID.test(id) || (hash && !VIMEO_HASH.test(hash))) return null;
    return vimeo(id, hash || undefined);
  }
  if (host === 'player.vimeo.com') {
    const id = u.pathname.match(/^\/video\/([0-9]+)$/)?.[1] ?? '';
    const hash = u.searchParams.get('h') ?? '';
    if (!VIMEO_ID.test(id) || (hash && !VIMEO_HASH.test(hash))) return null;
    return vimeo(id, hash || undefined);
  }
  if (host === 'open.spotify.com') {
    const parts = u.pathname.split('/').filter(Boolean);
    if (parts[0]?.startsWith('intl-')) parts.shift();
    const [kind, id] = parts[0] === 'embed' ? [parts[1], parts[2]] : [parts[0], parts[1]];
    if (!kind || !id || !SPOTIFY_KINDS.has(kind) || !SPOTIFY_ID.test(id)) return null;
    return { url: `https://open.spotify.com/embed/${kind}/${id}`, host, provider: 'spotify' };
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

/**
 * The start time a pasted YouTube link names (`t=90`, `t=1m30s`, `start=45`),
 * in whole seconds, or undefined. Only a plain bounded number survives, so
 * nothing else from the query string reaches the frame; a link shared at a
 * moment in the video still opens at that moment (tasks 72/73).
 */
function youtubeStartSeconds(u: URL): number | undefined {
  const raw = u.searchParams.get('t') ?? u.searchParams.get('start') ?? '';
  const m = raw.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/);
  if (!m || (!m[1] && !m[2] && !m[3])) return undefined;
  const seconds = Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
  return seconds > 0 && seconds <= 7 * 24 * 3600 ? seconds : undefined;
}

function youtube(id: string, startSeconds?: number): NormalizedEmbed {
  const start = startSeconds ? `?start=${startSeconds}` : '';
  return { url: `https://www.youtube-nocookie.com/embed/${id}${start}`, host: 'www.youtube-nocookie.com', provider: 'youtube' };
}
function vimeo(id: string, hash?: string): NormalizedEmbed {
  // Without the hash an unlisted video refuses to play in the frame.
  return { url: `https://player.vimeo.com/video/${id}${hash ? `?h=${hash}` : ''}`, host: 'player.vimeo.com', provider: 'vimeo' };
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
    `<div class="mayo-embed"><iframe style="display:block;width:100%;aspect-ratio:16/9;border:0" src="${escapeAttr(embed.url)}" title="${escapeAttr(title)}" ` +
    'loading="lazy" referrerpolicy="strict-origin-when-cross-origin" ' +
    'sandbox="allow-scripts allow-same-origin allow-presentation allow-popups" ' +
    'allow="accelerometer; autoplay; encrypted-media; picture-in-picture" allowfullscreen></iframe></div>'
  );
}

/**
 * The provider oEmbed endpoint for an allow-listed embed URL, or null. The endpoint host is
 * fixed per provider and the only input carried over is the validated id, so this can never
 * be turned into a fetch of an arbitrary address (no SSRF surface).
 */
export function oembedEndpointFor(raw: unknown): string | null {
  const embed = normalizeEmbedUrl(raw);
  if (!embed) return null;
  if (embed.provider === 'youtube') {
    const id = new URL(embed.url).pathname.split('/').pop()!;
    return `https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}&format=json`;
  }
  if (embed.provider === 'vimeo') {
    const u = new URL(embed.url);
    const id = u.pathname.split('/').pop()!;
    const hash = u.searchParams.get('h');
    const page = `https://vimeo.com/${id}${hash ? `/${hash}` : ''}`;
    return `https://vimeo.com/api/oembed.json?url=${encodeURIComponent(page)}`;
  }
  if (embed.provider === 'spotify') {
    const page = embed.url.replace('/embed/', '/');
    return `https://open.spotify.com/oembed?url=${encodeURIComponent(page)}`;
  }
  return null; // Maps providers have no oEmbed; the embed URL itself is the answer.
}

export interface OembedInfo {
  title: string | null;
  authorName: string | null;
  providerName: string | null;
  thumbnailUrl: string | null;
}

/**
 * Plain fields from a provider oEmbed answer. The provider's `html` is never kept: Mayo
 * builds its own sandboxed iframe from the normalised URL, so provider markup cannot
 * inject anything into a page.
 */
export function parseOembedResponse(data: unknown): OembedInfo | null {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return null;
  const row = data as Record<string, unknown>;
  const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 300) : null);
  const thumb = text(row.thumbnail_url);
  let thumbnailUrl: string | null = null;
  if (thumb) {
    try {
      const u = new URL(thumb);
      if (u.protocol === 'https:' && !u.username && !u.password) thumbnailUrl = u.toString();
    } catch {
      thumbnailUrl = null;
    }
  }
  return {
    title: text(row.title),
    authorName: text(row.author_name),
    providerName: text(row.provider_name),
    thumbnailUrl,
  };
}
