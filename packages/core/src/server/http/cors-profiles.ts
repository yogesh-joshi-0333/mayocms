/**
 * @module http/cors-profiles.ts
 * @description The two CORS profiles (task 144, API-CORS-001).
 *
 * - Admin profile (`CORS_ORIGIN`): the owner's own front end. Credentialed, every method, and the
 *   only profile the CSRF origin guard trusts for a signed-in save.
 * - Public profile (`CORS_PUBLIC_ORIGIN`): other sites that may read public answers in a browser.
 *   Read-only methods only and never credentialed, so a signed-in visitor's private view is never
 *   exposed to them and they gain no CSRF exemption.
 *
 * Both lists hold exact origins (`https://app.example`, scheme + host + port). A wildcard, a path,
 * embedded credentials or a non-http(s) scheme is invalid everywhere: in the environment it stops
 * startup, in Settings it is refused with 422. Nothing is silently ignored.
 */

export interface CorsProfiles {
  admin: string[];
  public: string[];
}

export interface CorsDecision {
  profile: 'admin' | 'public';
  credentials: boolean;
}

/** Most origins one profile may list; a longer list is a mistake, not a configuration. */
export const MAX_CORS_ORIGINS = 20;

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** One exact origin, normalized (`https://App.Example/` -> `https://app.example`), or null. */
export function normalizeCorsOrigin(raw: string): string | null {
  const value = raw.trim();
  if (!value || value === '*' || value === 'null') return null;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return null;
  if (parsed.pathname !== '/' && parsed.pathname !== '') return null;
  return parsed.origin;
}

/** Splits a comma-separated origin list into the valid origins and the entries that are not. */
export function parseCorsOrigins(raw: string): { origins: string[]; invalid: string[] } {
  const origins: string[] = [];
  const invalid: string[] = [];
  for (const part of raw.split(',')) {
    const entry = part.trim();
    if (!entry) continue;
    const origin = normalizeCorsOrigin(entry);
    if (origin === null) invalid.push(entry);
    else if (!origins.includes(origin)) origins.push(origin);
  }
  if (origins.length > MAX_CORS_ORIGINS) invalid.push(`more than ${MAX_CORS_ORIGINS} origins`);
  return { origins: origins.slice(0, MAX_CORS_ORIGINS), invalid };
}

/** What is wrong with an origin list, in words for Settings and startup errors; null when it is fine. */
export function corsOriginsProblem(raw: string): string | null {
  const { invalid } = parseCorsOrigins(raw);
  if (invalid.length === 0) return null;
  return `Enter full addresses like https://app.example.com, separated by commas (no "*", path or password). Not valid: ${invalid.join(', ')}`;
}

/**
 * The profile a browser request belongs to. `method` is the request method, or the
 * `Access-Control-Request-Method` of a preflight. An origin in both profiles is an admin origin.
 */
export function corsDecision(profiles: CorsProfiles, origin: string | undefined, method: string): CorsDecision | null {
  if (!origin) return null;
  const normalized = normalizeCorsOrigin(origin);
  if (normalized === null || normalized !== origin) return null;
  if (profiles.admin.includes(normalized)) return { profile: 'admin', credentials: true };
  if (profiles.public.includes(normalized) && READ_METHODS.has(method.toUpperCase())) {
    return { profile: 'public', credentials: false };
  }
  return null;
}
