/**
 * @module http/api-version.ts
 * @description The one REST API version constant (API-VER-001).
 */
export const API_VERSION = '1.0.0';

/**
 * Marks a response as coming from a deprecated endpoint (RFC 9745 `Deprecation`,
 * RFC 8594 `Sunset`, and a `Link: rel="successor-version"` hint).
 * `deprecatedAt` and `sunsetAt` are Date or ISO strings; `successor` is a path or URL.
 */
export interface DeprecationOptions {
  deprecatedAt: Date | string;
  sunsetAt?: Date | string;
  successor?: string;
}

function toDate(v: Date | string): Date {
  const d = v instanceof Date ? v : new Date(v);
  if (Number.isNaN(d.getTime())) throw new Error(`Invalid deprecation date: ${String(v)}`);
  return d;
}

export function deprecationHeaders(opts: DeprecationOptions): Record<string, string> {
  const headers: Record<string, string> = {
    Deprecation: `@${Math.floor(toDate(opts.deprecatedAt).getTime() / 1000)}`,
  };
  if (opts.sunsetAt) headers.Sunset = toDate(opts.sunsetAt).toUTCString();
  if (opts.successor) {
    if (/[<>\r\n]/.test(opts.successor)) throw new Error('Invalid successor URL');
    headers.Link = `<${opts.successor}>; rel="successor-version"`;
  }
  return headers;
}

/** Express middleware factory: sets the deprecation headers on every response of a route. */
export function deprecated(opts: DeprecationOptions) {
  const headers = deprecationHeaders(opts);
  return (_req: unknown, res: { setHeader(k: string, v: string): unknown }, next: () => void): void => {
    for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
    next();
  };
}
