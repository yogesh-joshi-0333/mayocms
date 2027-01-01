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
const YOUTUBE_PLAYLIST_ID = /^[A-Za-z0-9_-]{10,64}$/;
/** A plain decimal coordinate (no `1..2`, no exponent, no hex). */
const COORD = /^-?\d+(?:\.\d+)?$/;

function parseCoord(raw: string, min: number, max: number): number | null {
  if (!COORD.test(raw)) return null;
  const n = Number(raw);
  return n >= min && n <= max ? n : null;
}

/** A maps search text that may be carried into the embed URL, or null. */
function mapsQuery(raw: string | null | undefined): string | null {
  const q = (raw ?? '').trim();
  if (!q || q.length > 200 || /[\u0000-\u001f\u007f<>]/.test(q)) return null;
  return q;
}

function googleMapsEmbed(query: string): NormalizedEmbed {
  return { url: `https://www.google.com/maps?q=${encodeURIComponent(query)}&output=embed`, host: 'www.google.com', provider: 'google-maps' };
}

function osmEmbed(lat: number, lon: number, zoom: number, marker: boolean): NormalizedEmbed | null {
  if (!(zoom >= 1 && zoom <= 19)) return null;
  // Roughly the area a share link at this zoom shows; exact tiles are the provider's business.
  const lonHalf = 180 / 2 ** (zoom - 1);
  const latHalf = lonHalf * 0.6;
  const west = Math.max(-180, lon - lonHalf);
  const east = Math.min(180, lon + lonHalf);
  const south = Math.max(-90, lat - latHalf);
  const north = Math.min(90, lat + latHalf);
  if (west >= east || south >= north) return null;
  const fmt = (n: number) => String(Number(n.toFixed(6)));
  const bbox = `${fmt(west)},${fmt(south)},${fmt(east)},${fmt(north)}`;
  const markerPart = marker ? `&marker=${encodeURIComponent(`${fmt(lat)},${fmt(lon)}`)}` : '';
  return {
    url: `https://www.openstreetmap.org/export/embed.html?bbox=${encodeURIComponent(bbox)}&layer=mapnik${markerPart}`,
    host: 'www.openstreetmap.org',
    provider: 'openstreetmap',
  };
}

/**
 * Turns a pasted watch/share/embed URL into the embed URL Mayo will frame, or
 * null when it is not an allow-listed https embed. Query strings are dropped
 * (except the maps ones, which carry the place), so tracking parameters and
 * surprise parameters never reach the iframe.
 */
export function normalizeEmbedUrl(raw: unknown): NormalizedEmbed | null {
  // 4096, not 1000: a copied Google Maps /maps/embed?pb=… value alone can pass 1000 chars.
  if (typeof raw !== 'string' || raw.length > 4096) return null;
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  // No credentials, no non-default port: the allow-list is exact hosts on 443.
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
  const host = u.hostname.toLowerCase().replace(/\.$/, '');

  if (host === 'youtu.be') {
    const id = u.pathname.slice(1);
    return YOUTUBE_ID.test(id) ? youtube(id, youtubeStartSeconds(u)) : null;
  }
  if (['www.youtube.com', 'youtube.com', 'm.youtube.com', 'music.youtube.com', 'www.youtube-nocookie.com', 'youtube-nocookie.com'].includes(host)) {
    const watch = u.pathname === '/watch' ? (u.searchParams.get('v') ?? '') : '';
    const embed = u.pathname.match(/^\/(?:embed|shorts|live)\/([^/]+)$/)?.[1] ?? '';
    const id = watch || embed;
    if (id !== 'videoseries' && YOUTUBE_ID.test(id)) return youtube(id, youtubeStartSeconds(u));
    // Playlist share/embed links (a watch link naming a video keeps the video above).
    const list = u.pathname === '/playlist' || u.pathname === '/embed/videoseries' ? (u.searchParams.get('list') ?? '') : '';
    if (YOUTUBE_PLAYLIST_ID.test(list)) {
      return { url: `https://www.youtube-nocookie.com/embed/videoseries?list=${list}`, host: 'www.youtube-nocookie.com', provider: 'youtube' };
    }
    return null;
  }
  if (host === 'vimeo.com' || host === 'www.vimeo.com') {
    const m = u.pathname.match(/^\/(?:channels\/[A-Za-z0-9_-]+\/|groups\/[A-Za-z0-9_-]+\/videos\/)?([0-9]+)(?:\/([^/]+))?$/);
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
    if (parts[0] && /^intl-[a-z]{2}(?:-[a-z]{2})?$/.test(parts[0])) parts.shift();
    // Exact shape only: surplus segments are refused, not silently dropped.
    const [kind, id] = parts[0] === 'embed' && parts.length === 3 ? [parts[1], parts[2]]
      : parts.length === 2 ? [parts[0], parts[1]] : [undefined, undefined];
    if (!kind || !id || !SPOTIFY_KINDS.has(kind) || !SPOTIFY_ID.test(id)) return null;
    return { url: `https://open.spotify.com/embed/${kind}/${id}`, host, provider: 'spotify' };
  }
  if (host === 'www.google.com' || host === 'google.com' || host === 'maps.google.com') {
    if (u.pathname === '/maps/embed') {
      const pb = u.searchParams.get('pb') ?? '';
      if (!/^[A-Za-z0-9!._~%-]+$/.test(pb) || pb.length > 3500) return null;
      return { url: `https://www.google.com/maps/embed?pb=${encodeURIComponent(pb)}`, host: 'www.google.com', provider: 'google-maps' };
    }
    // The links people actually copy: a place, a search, or a bare map position.
    const place = u.pathname.match(/^\/maps\/place\/([^/]+)(?:\/@([^/]+))?(?:\/.*)?$/);
    if (place) {
      let name: string;
      try {
        name = decodeURIComponent(place[1].replace(/\+/g, ' '));
      } catch {
        return null;
      }
      if (place[2]) {
        const [lat, lon] = place[2].split(',');
        if (parseCoord(lat ?? '', -90, 90) === null || parseCoord(lon ?? '', -180, 180) === null) return null;
      }
      const q = mapsQuery(name);
      return q ? googleMapsEmbed(q) : null;
    }
    const at = u.pathname.match(/^\/maps\/@([^/]+)(?:\/.*)?$/);
    if (at) {
      const [lat, lon] = at[1].split(',');
      if (parseCoord(lat ?? '', -90, 90) === null || parseCoord(lon ?? '', -180, 180) === null) return null;
      return googleMapsEmbed(`${lat},${lon}`);
    }
    if (u.pathname === '/maps' || u.pathname === '/maps/' || u.pathname === '/maps/search' || u.pathname === '/maps/search/' || (host === 'maps.google.com' && u.pathname === '/')) {
      const q = mapsQuery(u.searchParams.get('q') ?? u.searchParams.get('query'));
      return q ? googleMapsEmbed(q) : null;
    }
    return null;
  }
  if (host === 'www.openstreetmap.org' || host === 'openstreetmap.org') {
    if (u.pathname === '/export/embed.html') {
      const [west, south, east, north] = (u.searchParams.get('bbox') ?? '').split(',');
      const w = parseCoord(west ?? '', -180, 180);
      const s = parseCoord(south ?? '', -90, 90);
      const e = parseCoord(east ?? '', -180, 180);
      const n = parseCoord(north ?? '', -90, 90);
      if (w === null || s === null || e === null || n === null || w >= e || s >= n) return null;
      const [mlat, mlon] = (u.searchParams.get('marker') ?? '').split(',');
      const markerOk = parseCoord(mlat ?? '', -90, 90) !== null && parseCoord(mlon ?? '', -180, 180) !== null;
      return {
        url: `https://www.openstreetmap.org/export/embed.html?bbox=${encodeURIComponent(`${west},${south},${east},${north}`)}&layer=mapnik${markerOk ? `&marker=${encodeURIComponent(`${mlat},${mlon}`)}` : ''}`,
        host: 'www.openstreetmap.org',
        provider: 'openstreetmap',
      };
    }
    // Share links: /#map=zoom/lat/lon or /?mlat=…&mlon=…&zoom=…
    const hash = u.hash.match(/^#map=(\d+(?:\.\d+)?)\/([^/&]+)\/([^/&]+)/);
    if (hash) {
      const lat = parseCoord(hash[2], -90, 90);
      const lon = parseCoord(hash[3], -180, 180);
      return lat === null || lon === null ? null : osmEmbed(lat, lon, Number(hash[1]), true);
    }
    const mlat = parseCoord(u.searchParams.get('mlat') ?? '', -90, 90);
    const mlon = parseCoord(u.searchParams.get('mlon') ?? '', -180, 180);
    if (mlat !== null && mlon !== null) {
      const zoom = Number(u.searchParams.get('zoom') ?? 15);
      return osmEmbed(mlat, mlon, Number.isFinite(zoom) ? zoom : 15, true);
    }
    return null;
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
/**
 * Least-privilege frame policy per provider (mirrored in parts.js for the
 * click-to-load swap): media players get autoplay/encrypted-media/PiP, maps
 * get no Permissions-Policy grants at all, and nobody gets sensors, clipboard,
 * forms, downloads, top-navigation or popup-escape. The sandbox tokens are the
 * minimum the providers need to play/render (scripts + their own origin).
 */
function framePolicy(embed: NormalizedEmbed): { allow: string | null; style: string } {
  const base = 'display:block;width:100%;border:0';
  if (embed.provider === 'google-maps' || embed.provider === 'openstreetmap') {
    return { allow: null, style: `${base};aspect-ratio:4/3` };
  }
  if (embed.provider === 'spotify') {
    const kind = new URL(embed.url).pathname.split('/')[2];
    const height = kind === 'track' || kind === 'episode' ? 152 : 352;
    return { allow: 'autoplay; encrypted-media; picture-in-picture', style: `${base};height:${height}px` };
  }
  return { allow: 'autoplay; encrypted-media; picture-in-picture', style: `${base};aspect-ratio:16/9` };
}

export function renderEmbedHtml(attrs: { url?: unknown; title?: unknown } | undefined, clickToLoad: boolean): string {
  const embed = normalizeEmbedUrl(attrs?.url);
  if (!embed) return '';
  const cleanTitle = typeof attrs?.title === 'string' ? attrs.title.replace(/[\u0000-\u001f\u007f]/g, ' ').trim() : '';
  const title = (cleanTitle || `Embedded content from ${embed.host}`).slice(0, 200);
  if (clickToLoad) {
    return (
      `<div class="mayo-embed" data-mayo-embed="${escapeAttr(embed.url)}" data-mayo-embed-title="${escapeAttr(title)}">` +
      `<button type="button" class="mayo-embed-load" aria-label="Load embedded content: ${escapeAttr(title)} (${escapeAttr(embed.host)})">Load embedded content from ${escapeAttr(embed.host)}</button> ` +
      `<a href="${escapeAttr(embed.url)}" rel="noopener noreferrer" target="_blank">${escapeAttr(title)}</a></div>`
    );
  }
  const { allow, style } = framePolicy(embed);
  return (
    `<div class="mayo-embed"><iframe style="${style}" src="${escapeAttr(embed.url)}" title="${escapeAttr(title)}" ` +
    'loading="lazy" referrerpolicy="strict-origin-when-cross-origin" ' +
    'sandbox="allow-scripts allow-same-origin allow-presentation allow-popups" ' +
    `${allow ? `allow="${allow}" ` : ''}allowfullscreen></iframe></div>`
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
    if (id === 'videoseries') return null; // Playlist: no single-video oEmbed answer to trust.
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
      // Only the providers' own image hosts: a provider answer must not be able to
      // point the editor's browser at an arbitrary (e.g. intranet) address.
      const imageHosts = new Set(['i.ytimg.com', 'i.vimeocdn.com', 'i.scdn.co']);
      if (u.protocol === 'https:' && !u.username && !u.password && !u.port && imageHosts.has(u.hostname.toLowerCase())) {
        thumbnailUrl = u.toString();
      }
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
