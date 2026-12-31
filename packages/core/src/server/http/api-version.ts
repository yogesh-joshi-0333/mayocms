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
  if (v instanceof Date) {
    if (Number.isNaN(v.getTime())) throw new Error('Invalid deprecation date.');
    return v;
  }
  // ISO only, and a real calendar date: `Jan 1 2027` and `2027-02-30` are refused, not reinterpreted.
  const match = typeof v === 'string' ? /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2}))?$/.exec(v) : null;
  if (!match) throw new Error('Invalid deprecation date: use an ISO date such as 2027-01-01.');
  const [, y, mo, d, h, mi, sec] = match;
  const day = new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d)));
  const realDay = day.getUTCFullYear() === Number(y) && day.getUTCMonth() === Number(mo) - 1 && day.getUTCDate() === Number(d);
  const realTime = h === undefined || (Number(h) <= 23 && Number(mi) <= 59 && (sec === undefined || Number(sec) <= 59));
  const parsed = new Date(h === undefined ? `${v}T00:00:00Z` : v);
  if (!realDay || !realTime || Number.isNaN(parsed.getTime())) throw new Error('Invalid deprecation date: use an ISO date such as 2027-01-01.');
  return parsed;
}

export function deprecationHeaders(opts: DeprecationOptions): Record<string, string> {
  if (!opts || typeof opts !== 'object') throw new Error('Invalid deprecation options.');
  const deprecatedAt = toDate(opts.deprecatedAt);
  const headers: Record<string, string> = {
    Deprecation: `@${Math.floor(deprecatedAt.getTime() / 1000)}`,
  };
  if (opts.sunsetAt) {
    const sunsetAt = toDate(opts.sunsetAt);
    if (sunsetAt.getTime() < deprecatedAt.getTime()) throw new Error('Invalid sunset date: it is before the deprecation date.');
    headers.Sunset = sunsetAt.toUTCString();
  }
  if (opts.successor) {
    // A site path or an https address, with nothing that can break out of the Link header.
    const successor = opts.successor;
    const isPath = successor.startsWith('/') && !successor.startsWith('//');
    let isHttps = false;
    try {
      const url = new URL(successor);
      isHttps = url.protocol === 'https:' && !url.username && !url.password;
    } catch {
      isHttps = false;
    }
    if (typeof successor !== 'string' || successor.length > 2048 || /[\s<>"'\\\u0000-\u001f\u007f]/.test(successor) || (!isPath && !isHttps)) {
      throw new Error('Invalid successor URL');
    }
    headers.Link = `<${successor}>; rel="successor-version"`;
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
