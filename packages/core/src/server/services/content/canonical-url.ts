/**
 * @module services/content/canonical-url.ts
 * @description The one public address of a page, built from the configured SITE_URL and not from the
 * request: behind a proxy or a preview host the request shows an internal address, and search engines
 * must be told the real one (`<link rel="canonical">`, `og:url`). The same configured address also
 * drives the canonical-host redirect (task 119): the `www`/bare twin of the site's own host, and
 * plain http on that host, answer one 301 to the canonical address.
 */

/** `siteUrl` + the page's path. Tracking and filter parameters are dropped; only a page number past 1 is kept. */
export function canonicalUrl(siteUrl: string, pathname: string, search = ''): string {
  // The plain spelling, like the host redirect's target: a SITE_URL written
  // `https://EXAMPLE.com.:443/` must not make the canonical link name the
  // spelling that redirects away. A path prefix on SITE_URL is kept.
  let base = siteUrl.trim().replace(/\/+$/, '');
  try {
    const site = new URL(siteUrl.trim());
    if (site.protocol === 'http:' || site.protocol === 'https:') {
      const host = site.hostname.toLowerCase().replace(/\.$/, '');
      const shown = host.includes(':') ? `[${host}]` : host;
      base = `${site.protocol}//${shown}${site.port ? `:${site.port}` : ''}${site.pathname.replace(/\/+$/, '')}`;
    }
  } catch {
    // Not an address at all: keep the configured text, as before.
  }
  const rawPath = pathname.startsWith('/') ? pathname : `/${pathname}`;
  // No trailing slash past the home page: that spelling 301s to this one
  // (canonicalPathRedirect), so it is never the canonical address itself.
  const path = rawPath.length > 1 ? rawPath.replace(/\/+$/, '') : rawPath;
  const pageText = new URLSearchParams(search).get('page') ?? '';
  const page = /^\d+$/.test(pageText) ? Number(pageText) : NaN;
  return `${base}${path}${Number.isInteger(page) && page > 1 ? `?page=${page}` : ''}`;
}

export interface CanonicalRequest {
  /** The scheme the request arrived on, as Express sees it (honours TRUST_PROXY). */
  protocol: string;
  /** The request's Host header, with port when present. */
  host: string;
  path: string;
  /** Query string with its leading `?`, or empty. Kept as sent: stripping tracking parameters is the canonical link's job, not a redirect's. */
  search: string;
  /**
   * The first `X-Forwarded-Proto` value, when a proxy sent one. Only used to avoid a redirect loop
   * when the proxy already terminated the canonical scheme but TRUST_PROXY is off, so Express still
   * sees plain http; it can only ever skip the scheme hop, never choose the target.
   */
  forwardedProto?: string;
}

function isLocalHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname.endsWith('.local') || !hostname.includes('.');
}

/**
 * The canonical address this request should 301 to, or null to serve it as asked.
 *
 * Deliberately narrow: only the site's own host and its `www`/bare twin move, so staging, preview
 * and extra domains pointed at the same install keep working, and a wrong SITE_URL cannot lock the
 * owner out of every address (the admin and API are exempt in the caller as well). The target is
 * built from the configured SITE_URL alone, never from the Host header, so a spoofed host cannot
 * turn this into an open redirect. Path and query are kept exactly; lowercasing and the trailing
 * slash are `canonicalPathRedirect`'s hop, after the owner's own redirect rules have had their say.
 */
export function canonicalHostRedirect(siteUrl: string, request: CanonicalRequest): string | null {
  let site: URL;
  try {
    site = new URL(siteUrl.trim());
  } catch {
    return null;
  }
  if (site.protocol !== 'http:' && site.protocol !== 'https:') return null;
  // A trailing dot is the same host spelled the DNS way (`example.com.`), on
  // either side: it names the canonical host, it is not a second copy to serve.
  const canonicalHost = site.hostname.toLowerCase().replace(/\.$/, '');
  if (isLocalHost(canonicalHost)) return null;

  const twin = canonicalHost.startsWith('www.') ? canonicalHost.slice(4) : `www.${canonicalHost}`;
  // Host header without its port; a twin only exists for names, so an IP or bracketed
  // request host simply never matches a named canonical host.
  const requestHost = request.host.trim().toLowerCase();
  const rawName = requestHost.replace(/:\d+$/, '');
  const requestName = rawName.replace(/\.$/, '');
  const rawPort = /:(\d+)$/.exec(requestHost)?.[1] ?? '';
  if (requestName !== canonicalHost && requestName !== twin) return null;
  // An explicit default port (`example.com:443` over https) is the same
  // address spelled out, so it compares as no port — and still moves to the
  // plain spelling below. Any other port is another service (a preview on
  // :8443 next to the site on :443): leave it.
  const defaultPort = request.protocol.toLowerCase() === 'https' ? '443' : '80';
  const explicitDefaultPort = rawPort !== '' && String(Number(rawPort)) === defaultPort;
  const requestPort = explicitDefaultPort ? '' : rawPort === '' ? '' : String(Number(rawPort));
  if (requestPort !== site.port) return null;
  const spellingDiffers = rawName !== requestName || explicitDefaultPort || rawPort !== requestPort;

  const scheme = site.protocol.slice(0, -1);
  const forwarded = request.forwardedProto?.split(',')[0]?.trim().toLowerCase();
  const schemeDiffers = request.protocol.toLowerCase() !== scheme && forwarded !== scheme;
  if (requestName === canonicalHost && !schemeDiffers && !spellingDiffers) return null;

  const path = request.path.startsWith('/') ? request.path : `/${request.path}`;
  // Built from the normalised host, not site.origin, so a SITE_URL itself
  // spelled with a trailing dot still sends visitors to the plain address.
  const origin = `${site.protocol}//${canonicalHost}${site.port ? `:${site.port}` : ''}`;
  return `${origin}${path}${request.search}`;
}

/**
 * The normalised public path to 301 to (lowercase, no trailing slash, no doubled slashes), or null
 * when the path is already canonical. Core slugs and plugin page paths are lowercase by rule, so an
 * uppercase address can only be a typed or linked variant of the lowercase one. Only ASCII letters
 * fold: percent-encoded bytes stay as sent and the router decodes them.
 */
export function canonicalPathRedirect(path: string, search = ''): string | null {
  if (!path.startsWith('/')) return null;
  if (/\/page\/\d+\/?$/.test(path)) return null; // pretty pagination has its own hop
  const normalised = (path.replace(/\/{2,}/g, '/').replace(/%[0-9A-Fa-f]{2}|[A-Z]/g, (c) => (c.startsWith('%') ? c : c.toLowerCase())).replace(/\/index\.html?$/i, '').replace(/\/+$/, '')) || '/';
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const page = params.get('page');
  if (page !== null) {
    const n = Number(page);
    if (!Number.isInteger(n) || n <= 1) params.delete('page');
    else if (page !== String(n)) params.set('page', String(n));
  }
  const query = params.toString();
  const target = query ? `${normalised}?${query}` : normalised;
  const current = search ? `${path}${search.startsWith('?') ? search : `?${search}`}` : path;
  return target === current ? null : target;
}
