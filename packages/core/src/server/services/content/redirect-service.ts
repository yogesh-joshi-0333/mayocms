import { randomUUID } from 'node:crypto';
import { and, asc, count, desc, eq, inArray, sql } from 'drizzle-orm';
import { getEnvConfig } from '../../config/env.js';
import { isServiceDiscoveryPath, isAuthDiscoveryPath } from '../../../shared/seo.js';
import { schemaFor, type MayoDB } from '../../db/client.js';
import { execAll, execGet, execRun } from '../../db/async-adapter.js';

export class RedirectError extends Error {
  public readonly httpStatus: number;
  public readonly code: string;

  constructor(code: string, message: string, httpStatus: number = 400) {
    super(message);
    this.name = 'RedirectError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

/** 301/308 permanent, 302/307 temporary (307/308 keep the request method), 410 Gone (no target). */
export type RedirectStatusCode = 301 | 302 | 307 | 308 | 410;
export const REDIRECT_STATUS_CODES: readonly RedirectStatusCode[] = [301, 302, 307, 308, 410];
export const MAX_REDIRECT_FROM_LENGTH = 300;
export const MAX_REDIRECT_TO_LENGTH = 1000;
/** A regex source is a pattern, not a path: shorter cap, and a cap on how many rules one request may try. */
export const MAX_REGEX_PATTERN_LENGTH = 200;
export const MAX_REGEX_REDIRECTS = 100;
/** Regex rules only run on paths up to this length; exact rules still match longer paths. */
export const MAX_REGEX_MATCH_PATH_LENGTH = 200;
/**
 * At most this many variable-length quantifiers in sequence on any one
 * alternation branch: each extra one multiplies the ways a failing path can
 * be split between segments, which is how a pattern stalls. Every quantifier
 * whose length can vary counts (`*`, `+`, `?`, `{n,}`, `{n,m}` with n < m) —
 * bounded repeats like `.{0,32}` stall the same way once enough of them sit
 * in sequence, so there is no size threshold below which they are free.
 * Exact repeats (`{4}`, `{4,4}`) cannot change length and do not count.
 */
export const MAX_SEQUENTIAL_VARIABLE_QUANTIFIERS = 2;

// Backslash (browsers read it as '/') and C0/DEL control characters.
const UNSAFE_URL_CHARS = /[\\\u0000-\u001f\u007f]/;

/**
 * Paths owned by the app itself; redirects, developer/no-code routes and plugin pages must
 * never shadow them. Prefix mounts reserve everything under them; single core addresses
 * reserve only themselves, so a site can still answer e.g.
 * `/.well-known/assetlinks.json` itself.
 */
const RESERVED_PREFIXES = [
  '/admin',
  '/admin-assets',
  '/api',
  '/setup',
  '/uploads',
  '/wp-json',
  '/_astro',
  '/theme-assets',
  '/plugin-assets',
  '/__mayo',
  '/wp-admin',
];
const RESERVED_EXACT = new Set([
  '/.well-known/security.txt',
  '/.well-known/gpc.json',
  '/.well-known/change-password',
  // Core public pages: a redirect, plugin page or no-code route must never
  // shadow sign-in/account/search or a signed preview link.
  '/login',
  '/register',
  '/account',
  '/search',
  '/__preview',
  '/.well-known/tdmrep.json',
  '/.well-known/api-catalog',
  '/.well-known/passkey-endpoints',
  '/.well-known/nodeinfo',
  '/.well-known/webfinger',
  '/nodeinfo/2.1',
  '/.well-known/host-meta',
  '/.well-known/host-meta.json',
  '/.well-known/openid-configuration',
  '/.well-known/oauth-authorization-server',
  '/.well-known/oauth-protected-resource',
  '/.well-known/caldav',
  '/.well-known/carddav',
  '/.well-known/jmap',
  '/healthz',
  '/readyz',
  '/metrics',
  '/csp-report',
  '/favicon.svg',
  '/favicon.ico',
  '/browserconfig.xml',
  '/robots.txt',
  '/llms.txt',
  '/mayo-consent.js',
  '/sitemap.xml',
  '/sitemap.xml.gz',
  '/sitemap.txt',
  '/rsd.xml',
  '/wlwmanifest.xml',
  '/wp-includes/wlwmanifest.xml',
  '/feed.xml',
  '/feed.atom',
  '/feed.json',
  '/llms-full.txt',
  '/opensearch.xml',
  '/manifest.webmanifest',
  '/humans.txt',
  '/oembed',
  '/sitemap.xsl',
  '/feed',
  '/opml.xml',
  '/speculation-rules.json',
  '/ai.txt',
  '/mayo-service-worker.js',
  '/mayo-sw-register.js',
  '/offline',
  '/apple-touch-icon.png',
  '/apple-touch-icon-precomposed.png',
  '/wp-sitemap.xml',
  '/sitemap_index.xml',
  '/sitemap-index.xml',
  '/wp-login.php',
  '/xmlrpc.php',
  // Legacy WordPress addresses a migrated site answers itself (see legacyWordPressTarget).
  '/index.php',
  '/wp-rss.php',
  '/wp-rss2.php',
  '/wp-feed.php',
  '/wp-rdf.php',
  '/wp-atom.php',
  '/wp-links-opml.php',
  '/wp-signup.php',
  '/wp-activate.php',
  '/wp-cron.php',
  '/wp-trackback.php',
  '/wp-mail.php',
  '/wp-comments-post.php',
]);
/**
 * Archive feeds (`/category/<slug>/feed.xml`, date and search feeds), author
 * contact cards and migrated uploads are the app's too. The archives themselves
 * (`/2026`, `/author/<username>`) stay ordinary public pages; `/search` itself is reserved above.
 */
const RESERVED_FEED_RE =
  /^(?:\/(?:category|tag|author)\/[^/]+|\/\d{4}(?:\/\d{2}(?:\/\d{2})?)?|\/search|\/page|\/[^/]+(?:\/[^/]+)?\/comments|\/comments|\/[^/]+)\/feed\.(?:xml|atom|json)$|^\/author\/[^/]+\.vcf$|^\/wp-content\/uploads\/.+$/;

function safeDecode(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

/** True when `path` is one of the app's own routes, matched on segment boundaries (`/admin-old` is not). */
export function isReservedPath(path: string): boolean {
  const p = safeDecode(path).toLowerCase();
  // Paged sitemaps (/sitemap-2.xml) are core routes too, but /sitemap-guide is a normal page.
  if (/^\/sitemap-[^/]+\.xml(?:\.gz)?$/.test(p)) return true;
  if (/^\/sitemap-\d+\.txt$/.test(p)) return true;
  // Markdown version of a post/page (`/<page>.md`, `/<type>/<slug>.md`), as app.ts serves it.
  if (/^\/(?:[^/]+\/)?[^/]+\.md$/.test(p)) return true;
  // OAuth discovery documents may carry the resource path after the prefix.
  if (isAuthDiscoveryPath(p)) return true;
  // Discovery addresses stay reserved with a trailing slash, as Express serves them.
  if (isServiceDiscoveryPath(p)) return true;
  return RESERVED_EXACT.has(p) || RESERVED_FEED_RE.test(p) || RESERVED_PREFIXES.some((prefix) => p === prefix || p.startsWith(`${prefix}/`));
}

/** Normalises a source path to its decoded form without query, hash or trailing slash. */
export function normalizeRedirectPath(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) {
    throw new RedirectError('INVALID_FROM_PATH', 'Source path must start with a single "/".', 400);
  }
  const withoutQuery = safeDecode(trimmed.split(/[?#]/)[0] ?? '/');
  if (withoutQuery.length > 1 && withoutQuery.endsWith('/')) {
    return withoutQuery.replace(/\/+$/, '');
  }
  return withoutQuery;
}

function normalizeSourcePath(raw: string): string {
  const fromPath = normalizeRedirectPath(raw);
  if (fromPath.length > MAX_REDIRECT_FROM_LENGTH) {
    throw new RedirectError('INVALID_FROM_PATH', `Source path can be at most ${MAX_REDIRECT_FROM_LENGTH} characters.`, 400);
  }
  if (UNSAFE_URL_CHARS.test(fromPath)) {
    throw new RedirectError('INVALID_FROM_PATH', 'Source path contains invalid characters.', 400);
  }
  if (isReservedPath(fromPath)) {
    throw new RedirectError('RESERVED_FROM_PATH', `Source path '${fromPath}' is reserved by the application.`, 400);
  }
  return fromPath;
}

export function validateRedirectTarget(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length > MAX_REDIRECT_TO_LENGTH) {
    throw new RedirectError('INVALID_TO_URL', `Target URL can be at most ${MAX_REDIRECT_TO_LENGTH} characters.`, 400);
  }
  if (!trimmed) {
    throw new RedirectError('INVALID_TO_URL', 'Target URL is required.', 400);
  }
  if (UNSAFE_URL_CHARS.test(trimmed)) {
    throw new RedirectError('INVALID_TO_URL', 'Target URL must not contain backslashes or control characters.', 400);
  }
  if (trimmed.startsWith('/')) {
    const base = 'http://local.invalid';
    let host: string;
    try {
      host = new URL(trimmed, base).host;
    } catch {
      host = '';
    }
    if (trimmed.startsWith('//') || host !== 'local.invalid') {
      throw new RedirectError('INVALID_TO_URL', 'Relative target must stay on this site.', 400);
    }
    return trimmed;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new RedirectError('INVALID_TO_URL', 'Target URL must be a relative path or an http(s) URL.', 400);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new RedirectError('INVALID_TO_URL', 'External target URL must use http or https.', 400);
  }
  return parsed.href;
}

// ---------------------------------------------------------------------------
// Regex redirects (#118): the source is an anchored pattern (`^/old/(.*)$`) and the target may
// reuse captures (`/new/$1`). A pattern runs on every public request that no exact rule matched,
// in this process, with no way to interrupt it — so the limits below are the safety story, not
// decoration: anchored, length-capped, no backreferences or lookarounds, and no quantified group
// whose insides can match the same text more than one way (the classic `(a+)+` stall). Exact
// rules always win; regex rules run oldest first; at most MAX_REGEX_REDIRECTS may exist.
// ---------------------------------------------------------------------------

export interface RegexRedirectPattern {
  pattern: string;
  groupCount: number;
  regex: RegExp;
}

function invalidPattern(message: string): RedirectError {
  return new RedirectError('INVALID_REGEX_PATTERN', message, 400);
}

/** Validates a regex redirect source and compiles it. Throws RedirectError with a plain-words reason. */
export function validateRegexPattern(raw: string): RegexRedirectPattern {
  const pattern = raw.trim();
  if (pattern.length > MAX_REGEX_PATTERN_LENGTH) {
    throw invalidPattern(`Regex pattern can be at most ${MAX_REGEX_PATTERN_LENGTH} characters.`);
  }
  if (!pattern.startsWith('^/') || !pattern.endsWith('$') || pattern.endsWith('\\$')) {
    throw invalidPattern('Regex pattern must be anchored, like ^/old/(.*)$.');
  }
  if (/[\u0000-\u001f\u007f]/.test(pattern)) {
    throw invalidPattern('Regex pattern contains invalid characters.');
  }
  if (/\(\?[=!<]/.test(pattern) || /\\[1-9k]/.test(pattern)) {
    throw invalidPattern('Regex pattern must not use lookarounds or backreferences.');
  }

  // One pass over the pattern: count capture groups, and refuse a quantifier on a group that
  // itself contains a quantifier or a choice — `(a+)+`, `(.*)*`, `(a|aa)+` can take exponential
  // time on a path an unauthenticated visitor chooses. A quantified plain group (`(ab)+`) is fine.
  let groupCount = 0;
  let quantifiers = 0;
  let choices = 0;
  // Per alternation branch: `variable` counts the variable-length quantifiers
  // on the current branch, `worst` the heaviest finished branch. The root
  // frame is the whole pattern.
  interface Frame { risky: boolean; variable: number; worst: number }
  const stack: Frame[] = [{ risky: false, variable: 0, worst: 0 }];
  let lastWasQuantifier = false;
  let lastGroupRisky: boolean | null = null;
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]!;
    if (ch === '\\') { i++; lastWasQuantifier = false; lastGroupRisky = null; continue; }
    if (ch === '[') {
      // Character class: skip to its close. In JavaScript `[]` is an empty class and
      // `[^]` matches any character, so the first unescaped `]` always closes it;
      // treating that `]` as a literal would swallow the rest of the pattern unscanned.
      i++;
      if (pattern[i] === '^') i++;
      while (i < pattern.length && pattern[i] !== ']') { if (pattern[i] === '\\') i++; i++; }
      lastWasQuantifier = false; lastGroupRisky = null; continue;
    }
    if (ch === '(') {
      if (pattern.startsWith('(?:', i)) i += 2;
      else if (pattern[i + 1] === '?') {
        // (?i:…), (?<name>…), (?'name'…): the scanner cannot count these as
        // captures, so a $1 target could reuse a group that does not exist.
        throw invalidPattern('Regex pattern must not use lookarounds, named groups or inline flags; use (?:…) for a non-capturing group.');
      } else groupCount++;
      stack.push({ risky: false, variable: 0, worst: 0 });
      lastWasQuantifier = false; lastGroupRisky = null; continue;
    }
    if (ch === ')') {
      if (stack.length === 1) throw invalidPattern('Regex pattern has an unmatched ).');
      const group = stack.pop()!;
      const parent = stack[stack.length - 1]!;
      parent.risky ||= group.risky;
      parent.variable += Math.max(group.worst, group.variable);
      lastGroupRisky = group.risky;
      lastWasQuantifier = false; continue;
    }
    if (ch === '|') {
      choices++;
      const frame = stack[stack.length - 1]!;
      if (stack.length > 1) frame.risky = true;
      frame.worst = Math.max(frame.worst, frame.variable);
      frame.variable = 0;
      lastWasQuantifier = false; lastGroupRisky = null; continue;
    }
    const brace = ch === '{' ? /^\{(\d+)(?:,(\d*))?\}/.exec(pattern.slice(i)) : null;
    if (ch === '*' || ch === '+' || ch === '?' || brace) {
      // A `?` right after a quantifier is the lazy marker (`.*?`), not a second quantifier.
      if (ch === '?' && lastWasQuantifier) { lastWasQuantifier = false; continue; }
      if (lastWasQuantifier) throw invalidPattern('Regex pattern quantifies the same thing twice.');
      if (lastGroupRisky) {
        throw invalidPattern('Regex pattern repeats a group that can match the same text more than one way; simplify it so it cannot stall the server.');
      }
      quantifiers++;
      const frame = stack[stack.length - 1]!;
      if (stack.length > 1) frame.risky = true;
      // Every variable-length quantifier counts towards the sequential cap:
      // `*`, `+`, `?`, `{n,}` and `{n,m}` with n != m, however small the
      // range. Only exact repeats (`{4}`, `{4,4}`) are free, because they
      // cannot change how the path is split between segments. (A lazy `?`
      // after a quantifier was handled above and never reaches here.)
      const variable = ch === '*' || ch === '+' || ch === '?'
        || (brace !== null && brace[0].includes(',')
          && (brace[2] === '' || Number(brace[2]) !== Number(brace[1])));
      if (variable) frame.variable++;
      if (brace) i += brace[0].length - 1;
      lastWasQuantifier = true; lastGroupRisky = null; continue;
    }
    lastWasQuantifier = false; lastGroupRisky = null;
  }
  if (stack.length > 1) throw invalidPattern('Regex pattern has an unmatched (.');
  if (groupCount > 9) throw invalidPattern('Regex pattern can have at most 9 capture groups ($1 to $9).');
  if (quantifiers > 24 || choices > 12) throw invalidPattern('Regex pattern is too complex; split it into simpler rules.');
  const root = stack[0]!;
  if (Math.max(root.worst, root.variable) > MAX_SEQUENTIAL_VARIABLE_QUANTIFIERS) {
    throw invalidPattern(
      `Regex pattern has more than ${MAX_SEQUENTIAL_VARIABLE_QUANTIFIERS} variable-length quantifiers in sequence (like (.*)- or (.{0,32}) twice); ` +
      'each extra one can stall the server on a long path, so split it into simpler rules.'
    );
  }

  // The literal start must not claim the app's own addresses. (The request path check also skips
  // reserved paths at runtime, so a pattern can never shadow them; this just refuses a dead rule.)
  const literal = pattern.slice(1).split(/[.\\*+?()\[\]{|}$]/)[0] ?? '';
  if (literal && isReservedPath(literal)) {
    throw new RedirectError('RESERVED_FROM_PATH', `Source path '${literal}' is reserved by the application.`, 400);
  }

  let regex: RegExp;
  try {
    regex = new RegExp(pattern);
  } catch {
    throw invalidPattern('Regex pattern is not a valid regular expression.');
  }
  if (regex.test('')) throw invalidPattern('Regex pattern must not match an empty path.');
  return { pattern, groupCount, regex };
}

/**
 * Validates a regex redirect target template. `$1`..`$9` reuse captures; every `$` must be one of
 * those, and a placeholder may never sit where it could choose the scheme or host (`$1`, `/$1`,
 * `https://$1.example.com/…`) — the fixed part of the target decides where visitors land.
 */
export function validateRegexTarget(raw: string, groupCount: number): string {
  const trimmed = raw.trim();
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed[i] !== '$') continue;
    const digit = trimmed[i + 1] ?? '';
    if (!/[1-9]/.test(digit) || Number(digit) > groupCount) {
      throw new RedirectError('INVALID_TO_URL', `Target can only reuse captures $1 to $${groupCount} from the pattern.`, 400);
    }
    i++;
  }
  const firstPlaceholder = trimmed.indexOf('$');
  if (firstPlaceholder !== -1) {
    if (trimmed.startsWith('/')) {
      if (firstPlaceholder < 2) {
        throw new RedirectError('INVALID_TO_URL', 'Target must start with a fixed path before any $ capture, like /new/$1.', 400);
      }
    } else {
      const hostEnd = trimmed.indexOf('/', trimmed.indexOf('://') + 3);
      if (hostEnd === -1 || firstPlaceholder < hostEnd) {
        throw new RedirectError('INVALID_TO_URL', 'A $ capture cannot be part of the target host; put it in the path, like https://example.com/new/$1.', 400);
      }
    }
  }
  // The template with a sample capture must pass the same checks as an exact target.
  validateRedirectTarget(trimmed.replace(/\$[1-9]/g, 'x'));
  return trimmed;
}

/**
 * Fills a target template with the captures from one request. Captures are encoded segment by
 * segment, so a captured `?`, `#`, backslash or space cannot inject a query, fragment or host;
 * `/` inside a capture stays a path separator. The caller re-validates the result before use.
 */
export function substituteRegexTarget(template: string, captures: Array<string | undefined>): string {
  return template.replace(/\$([1-9])/g, (_m, digit: string) => {
    const capture = captures[Number(digit) - 1] ?? '';
    return capture.split('/').map((segment) => encodeURIComponent(segment)).join('/');
  });
}

/**
 * The stored target for a status code: a 410 has none (a target with it is a mistake), every other
 * code needs a valid one. `undefined` on update keeps the stored target unless the code becomes 410.
 */
function resolveTarget(
  statusCode: RedirectStatusCode,
  raw: string | undefined,
  existing = '',
  regexGroupCount?: number
): string {
  if (statusCode === 410) {
    if (raw !== undefined && raw.trim() !== '' && raw !== existing) {
      throw new RedirectError('INVALID_TO_URL', 'A 410 (Gone) redirect has no target URL.', 400);
    }
    return '';
  }
  const target = raw ?? existing;
  return regexGroupCount === undefined ? validateRedirectTarget(target) : validateRegexTarget(target, regexGroupCount);
}

/** The stored source for a rule: a normalised path, or a validated pattern with its group count. */
function resolveSource(raw: string, isRegex: boolean): { fromPath: string; groupCount?: number } {
  if (!isRegex) return { fromPath: normalizeSourcePath(raw) };
  const { pattern, groupCount } = validateRegexPattern(raw);
  return { fromPath: pattern, groupCount };
}

/** The local path a target points at (relative, or absolute on SITE_URL's host), else null. */
function extractComparablePath(toUrl: string): string | null {
  if (toUrl.startsWith('/')) {
    return normalizeRedirectPath(toUrl);
  }
  try {
    const target = new URL(toUrl);
    if (target.host === new URL(getEnvConfig().SITE_URL).host) {
      return normalizeRedirectPath(target.pathname);
    }
  } catch {
    // Unparseable SITE_URL: treat the target as external.
  }
  return null;
}

interface LoopCandidate {
  fromPath: string;
  toUrl: string;
  isRegex?: boolean;
}

/**
 * Refuses a rule that would send visitors round in a circle. Exact chains are followed exactly;
 * a regex rule is followed with a sample capture (`x` for each group), so `^/a/(.*)$` -> `/a/$1`
 * and a target that lands back on a pattern are caught, while a loop that only closes for some
 * other capture value is left to the browser's own redirect limit. The whole stored chain is
 * followed, however long: a loop that only closes after many hops is still a loop.
 */
async function assertNoLoop(
  db: MayoDB,
  candidate: LoopCandidate,
  excludeId?: string,
  pending?: LoopCandidate[]
): Promise<void> {
  const { redirects } = schemaFor(db);
  if (!candidate.toUrl) return; // 410: nothing to loop through.
  const sampleTarget = candidate.isRegex ? substituteRegexTarget(candidate.toUrl, Array(9).fill('x')) : candidate.toUrl;
  const directTarget = extractComparablePath(sampleTarget);
  if (!directTarget) return;
  const candidateRegex = candidate.isRegex ? validateRegexPattern(candidate.fromPath).regex : null;
  if (!candidateRegex && directTarget === candidate.fromPath) {
    throw new RedirectError('REDIRECT_LOOP', 'Redirect cannot point to itself.', 400);
  }
  if (candidateRegex?.test(directTarget)) {
    throw new RedirectError('REDIRECT_LOOP', 'Redirect target matches its own pattern.', 400);
  }

  const all = await execAll(db.select().from(redirects));
  const exact = new Map<string, string>();
  const patterns: Array<{ regex: RegExp; toUrl: string }> = [];
  const addRule = (fromPath: string, toUrl: string, isRegex: boolean) => {
    if (isRegex) {
      try { patterns.push({ regex: validateRegexPattern(fromPath).regex, toUrl }); } catch { /* a stored pattern that no longer validates never matches */ }
    } else {
      exact.set(normalizeRedirectPath(fromPath), toUrl);
    }
  };
  for (const row of all) {
    if (excludeId && row.id === excludeId) continue;
    addRule(row.fromPath, row.toUrl, row.isRegex);
  }
  if (pending) for (const rule of pending) addRule(rule.fromPath, rule.toUrl, Boolean(rule.isRegex));

  const visited = new Set<string>(candidateRegex ? [] : [candidate.fromPath]);
  let cursor: string | null = directTarget;
  // Exact hops visit distinct paths, so the stored rules bound the walk; the
  // extra margin covers regex hops that mint a new path each time. A chain
  // still going at the cap is refused rather than waved through unchecked.
  const maxSteps = all.length + (pending?.length ?? 0) + 25;
  for (let steps = 0; steps < maxSteps && cursor; steps++) {
    if (visited.has(cursor) || (cursor.length <= MAX_REGEX_MATCH_PATH_LENGTH && candidateRegex?.test(cursor))) {
      throw new RedirectError('REDIRECT_LOOP', `Redirect loop detected involving '${cursor}'.`, 400);
    }
    visited.add(cursor);
    let nextTo = exact.get(cursor);
    // Regex rules never run on a longer path at request time, so they cannot
    // carry a loop through one either.
    if (nextTo === undefined && cursor.length <= MAX_REGEX_MATCH_PATH_LENGTH) {
      for (const rule of patterns) {
        const match = rule.regex.exec(cursor);
        if (match) { nextTo = substituteRegexTarget(rule.toUrl, match.slice(1)); break; }
      }
    }
    cursor = nextTo ? extractComparablePath(nextTo) : null; // '' is a 410: the chain ends there.
  }
  if (cursor) {
    throw new RedirectError('REDIRECT_LOOP', `Redirect chain through '${cursor}' is too long to prove it ends; shorten it first.`, 400);
  }
}

async function assertRegexRoom(db: MayoDB, excludeId?: string): Promise<void> {
  const { redirects } = schemaFor(db);
  const rows = await execAll(db.select({ id: redirects.id }).from(redirects).where(eq(redirects.isRegex, true)));
  const others = rows.filter((r) => r.id !== excludeId).length;
  if (others >= MAX_REGEX_REDIRECTS) {
    throw new RedirectError('REGEX_LIMIT', `At most ${MAX_REGEX_REDIRECTS} regex redirects can exist; delete one first.`, 400);
  }
}

/**
 * Follows a same-site target through existing redirects to the final address, so a new or
 * edited rule never creates a chain (visitors and crawlers take one hop). A chain ending in
 * a 410 makes the rule itself a 410. Query strings on the final target are kept; the rule's
 * own status code is kept otherwise. Loops were already refused by assertNoLoop.
 */
async function flattenTarget(
  db: MayoDB,
  statusCode: RedirectStatusCode,
  toUrl: string,
  excludeId?: string,
  isRegex = false
): Promise<{ statusCode: RedirectStatusCode; toUrl: string }> {
  // A regex target is a template ($1/$2): it cannot be flattened through
  // exact rules without losing its captures, so it is stored as written.
  if (statusCode === 410 || !toUrl || isRegex) return { statusCode, toUrl };
  const { redirects } = schemaFor(db);
  const all = await execAll(db.select().from(redirects));
  const byFrom = new Map<string, { toUrl: string; statusCode: number }>();
  for (const row of all) {
    // Regex rows are patterns, not paths: normalising one throws, and an
    // exact chain cannot be flattened through a capture template.
    if (row.isRegex || (excludeId && row.id === excludeId)) continue;
    byFrom.set(normalizeRedirectPath(row.fromPath), { toUrl: row.toUrl, statusCode: row.statusCode });
  }
  let current = toUrl;
  // One hop per stored exact rule at most; a stored cycle simply stops at
  // the cap instead of spinning.
  for (let steps = 0; steps <= byFrom.size; steps++) {
    const path = extractComparablePath(current);
    if (!path) break;
    const next = byFrom.get(path);
    if (!next) break;
    if (next.statusCode === 410 || !next.toUrl) return { statusCode: 410, toUrl: '' };
    current = next.toUrl;
  }
  return { statusCode, toUrl: current };
}

export async function countRedirects(db: MayoDB): Promise<number> {
  const { redirects } = schemaFor(db);
  const row = await execGet(db.select({ n: count() }).from(redirects));
  return Number(row?.n ?? 0);
}

export const REDIRECT_SORT_FIELDS = ['fromPath', 'toUrl', 'statusCode', 'hits', 'createdAt'] as const;
export type RedirectSortField = (typeof REDIRECT_SORT_FIELDS)[number];

/** Without options it returns every redirect (internal callers); the route pages it. */
export async function listRedirects(
  db: MayoDB,
  options: { limit?: number; offset?: number; sort?: RedirectSortField; descending?: boolean } = {}
) {
  const { redirects } = schemaFor(db);
  const column = options.sort ? redirects[options.sort] : redirects.createdAt;
  const order = options.sort && !options.descending ? asc(column) : desc(column);
  return execAll(
    db
      .select()
      .from(redirects)
      .orderBy(order, desc(redirects.id))
      .limit(options.limit ?? 100000)
      .offset(options.offset ?? 0)
  );
}

/** One redirect by id, or null. */
export async function getRedirect(db: MayoDB, id: string) {
  const { redirects } = schemaFor(db);
  return (await execGet(db.select().from(redirects).where(eq(redirects.id, id)))) ?? null;
}

/** A creation time after every stored regex rule, so oldest-first priority is creation order even within one millisecond, after an import, or under clock skew. */
async function nextRegexCreatedAt(db: MayoDB, excludeId?: string): Promise<string> {
  const { redirects } = schemaFor(db);
  const latest = await execGet(
    db.select({ id: redirects.id, createdAt: redirects.createdAt }).from(redirects)
      .where(eq(redirects.isRegex, true)).orderBy(desc(redirects.createdAt), desc(redirects.id)).limit(1)
  );
  const now = Date.now();
  const latestMs = latest && latest.id !== excludeId ? Date.parse(latest.createdAt) : Number.NaN;
  return new Date(Number.isNaN(latestMs) || latestMs < now ? now : latestMs + 1).toISOString();
}

export async function createRedirect(
  db: MayoDB,
  input: { fromPath: string; toUrl?: string; statusCode: RedirectStatusCode; isRegex?: boolean }
) {
  const { redirects } = schemaFor(db);
  const isRegex = Boolean(input.isRegex);
  const { fromPath, groupCount } = resolveSource(input.fromPath, isRegex);
  const toUrl = resolveTarget(input.statusCode, input.toUrl, '', groupCount);

  const existing = await execGet(db.select().from(redirects).where(eq(redirects.fromPath, fromPath)));
  if (existing) {
    throw new RedirectError('REDIRECT_EXISTS', `A redirect from '${fromPath}' already exists.`, 409);
  }
  if (isRegex) await assertRegexRoom(db);

  await assertNoLoop(db, { fromPath, toUrl, isRegex });
  const flat = await flattenTarget(db, input.statusCode, toUrl, undefined, isRegex);

  const id = randomUUID();
  const createdAt = isRegex ? await nextRegexCreatedAt(db) : new Date().toISOString();
  await execRun(
    db.insert(redirects).values({
      id,
      fromPath,
      toUrl: flat.toUrl,
      statusCode: flat.statusCode,
      isRegex,
      hits: 0,
      createdAt,
    })
  );
  invalidateRedirectCache();
  if (!isRegex) await clearNotFound(db, fromPath).catch(() => {});
  return (await execGet(db.select().from(redirects).where(eq(redirects.id, id))))!;
}

export async function updateRedirect(
  db: MayoDB,
  id: string,
  input: { fromPath?: string; toUrl?: string; statusCode?: RedirectStatusCode; isRegex?: boolean }
) {
  const { redirects } = schemaFor(db);
  const existing = await execGet(db.select().from(redirects).where(eq(redirects.id, id)));
  if (!existing) {
    throw new RedirectError('REDIRECT_NOT_FOUND', 'Redirect not found.', 404);
  }

  const nextIsRegex = input.isRegex ?? existing.isRegex;
  const { fromPath: nextFrom, groupCount } = resolveSource(input.fromPath ?? existing.fromPath, nextIsRegex);
  const nextCode = input.statusCode ?? (existing.statusCode as RedirectStatusCode);
  const nextTo = resolveTarget(nextCode, input.toUrl, existing.toUrl, groupCount);

  if (nextFrom !== existing.fromPath) {
    const conflict = await execGet(db.select().from(redirects).where(eq(redirects.fromPath, nextFrom)));
    if (conflict) {
      throw new RedirectError('REDIRECT_EXISTS', `A redirect from '${nextFrom}' already exists.`, 409);
    }
  }
  if (nextIsRegex && !existing.isRegex) await assertRegexRoom(db, id);

  await assertNoLoop(db, { fromPath: nextFrom, toUrl: nextTo, isRegex: nextIsRegex }, id);
  const flat = await flattenTarget(db, nextCode, nextTo, id, nextIsRegex);

  await execRun(
    db
      .update(redirects)
      .set({
        fromPath: nextFrom, toUrl: flat.toUrl, statusCode: flat.statusCode, isRegex: nextIsRegex,
        // A rule that only now becomes a pattern joins the back of the regex queue.
        ...(nextIsRegex && !existing.isRegex ? { createdAt: await nextRegexCreatedAt(db, id) } : {}),
      })
      .where(eq(redirects.id, id))
  );
  invalidateRedirectCache();
  return (await execGet(db.select().from(redirects).where(eq(redirects.id, id))))!;
}

export async function deleteRedirect(db: MayoDB, id: string): Promise<void> {
  const { redirects } = schemaFor(db);
  const existing = await execGet(db.select({ id: redirects.id }).from(redirects).where(eq(redirects.id, id)));
  if (!existing) {
    throw new RedirectError('REDIRECT_NOT_FOUND', 'Redirect not found.', 404);
  }
  await execRun(db.delete(redirects).where(eq(redirects.id, id)));
  invalidateRedirectCache();
}

type RedirectEntry = { id: string; toUrl: string; statusCode: number };
type RegexEntry = RedirectEntry & { regex: RegExp };
interface RedirectRules {
  exact: Map<string, RedirectEntry>;
  /** Oldest first, so the rule the owner made first wins when two patterns match. */
  patterns: RegexEntry[];
}
let redirectCache: { db: MayoDB; rules: RedirectRules } | null = null;
let redirectCacheGeneration = 0;

/** Drops the in-memory redirect rules; the next request reloads them. */
export function invalidateRedirectCache(): void {
  redirectCache = null;
  redirectCacheGeneration += 1;
}

async function loadRedirectRules(db: MayoDB): Promise<RedirectRules> {
  // Keyed by connection so a restored or re-initialised database is never served stale rules.
  if (redirectCache?.db === db) return redirectCache.rules;
  const { redirects } = schemaFor(db);
  const generation = redirectCacheGeneration;
  const rows = await execAll(db.select().from(redirects).orderBy(asc(redirects.createdAt), asc(redirects.id)));
  const rules: RedirectRules = { exact: new Map(), patterns: [] };
  for (const row of rows) {
    if (row.isRegex) {
      // A stored pattern that no longer validates (limits tightened, hand-edited row) never
      // matches, rather than running unchecked on visitor-chosen paths.
      try {
        rules.patterns.push({ id: row.id, toUrl: row.toUrl, statusCode: row.statusCode, regex: validateRegexPattern(row.fromPath).regex });
      } catch { /* skip */ }
    } else {
      // Rows saved before paths were stored decoded still match.
      rules.exact.set(normalizeRedirectPath(row.fromPath), { id: row.id, toUrl: row.toUrl, statusCode: row.statusCode });
    }
  }
  // A write during the SELECT invalidated this snapshot: use it once, don't cache it.
  if (generation === redirectCacheGeneration) redirectCache = { db, rules };
  return rules;
}

/** Looks up a redirect for the request path; hit counting runs in the background. */
/**
 * The address a visitor is sent to: when the rule's target carries no query of its own, the
 * visitor's query rides along (a campaign link `?utm_source=…` keeps working through a moved
 * page); a target with its own query, and a 410, are sent exactly as written.
 */
export function withPreservedQuery(toUrl: string, query: string, statusCode: number): string {
  if (statusCode === 410 || !query || query.length > 1000 || /[\u0000-\u0020\u007f]/.test(query)) return toUrl;
  if (toUrl.includes('?')) return toUrl;
  const hash = toUrl.indexOf('#');
  return hash === -1 ? `${toUrl}?${query}` : `${toUrl.slice(0, hash)}?${query}${toUrl.slice(hash)}`;
}

export async function matchAndRecordRedirect(
  db: MayoDB,
  requestPath: string,
  onHitError: (err: unknown) => void = () => {},
  query = ''
): Promise<{ toUrl: string; statusCode: number } | null> {
  let normalized: string;
  try {
    normalized = normalizeRedirectPath(requestPath);
  } catch {
    return null;
  }

  const rules = await loadRedirectRules(db);
  let match = rules.exact.get(normalized) ?? null;
  let toUrl = match?.toUrl ?? '';
  if (!match && normalized.length <= MAX_REGEX_MATCH_PATH_LENGTH) {
    for (const rule of rules.patterns) {
      const found = rule.regex.exec(normalized);
      if (!found) continue;
      if (rule.statusCode === 410) {
        match = rule;
        toUrl = '';
        break;
      }
      try {
        // The substituted target must pass the same checks as an exact one; a capture that
        // somehow breaks them means this rule does not fire for this path.
        toUrl = validateRedirectTarget(substituteRegexTarget(rule.toUrl, found.slice(1)));
      } catch {
        continue;
      }
      match = rule;
      break;
    }
  }
  if (!match) return null;

  const { redirects } = schemaFor(db);
  execRun(
    db
      .update(redirects)
      .set({ hits: sql`${redirects.hits} + 1` })
      .where(eq(redirects.id, match.id))
  ).catch(onHitError);

  // `toUrl` is the substituted target for a regex rule (the stored template
  // still carries $1/$2 placeholders); exact rules and 410s pass through as-is.
  return { toUrl: withPreservedQuery(toUrl, query, match.statusCode), statusCode: match.statusCode };
}

/** The public path of a post: pages live at the root, other types under their slug. */
export function postPublicPath(postTypeSlug: string, slug: string): string {
  return postTypeSlug === 'page' ? `/${slug}` : `/${postTypeSlug}/${slug}`;
}

/** `toUrl` rewritten from the old address to the new one (query kept), or null when it points elsewhere. */
function retargetInbound(toUrl: string, from: string, to: string): string | null {
  if (!toUrl) return null;
  if (toUrl.startsWith('/')) {
    const cut = toUrl.search(/[?#]/);
    const pathPart = cut === -1 ? toUrl : toUrl.slice(0, cut);
    const suffix = cut === -1 ? '' : toUrl.slice(cut);
    try {
      return normalizeRedirectPath(pathPart) === from ? `${to}${suffix}` : null;
    } catch {
      return null;
    }
  }
  try {
    const target = new URL(toUrl);
    if (target.host !== new URL(getEnvConfig().SITE_URL).host) return null;
    if (normalizeRedirectPath(target.pathname) !== from) return null;
    target.pathname = to;
    return target.href;
  } catch {
    return null;
  }
}

/**
 * Keeps old links alive when a published post gets a new slug: adds a 301 from the old address to the
 * new one. Redirects that already pointed at the old address are moved on to the new one (no chains),
 * and a stale redirect from the new address is dropped (it would loop). Owners can switch it off with the
 * site setting `auto_redirect_on_slug_change` = `false`. Returns true when a redirect was created.
 */
export async function redirectOnSlugChange(
  db: MayoDB,
  input: { postTypeSlug: string; oldSlug: string; newSlug: string; wasPublic: boolean }
): Promise<boolean> {
  if (!input.wasPublic || input.oldSlug === input.newSlug) return false;
  const { redirects, siteSettings } = schemaFor(db);
  const flag = await execGet(db.select({ value: siteSettings.value }).from(siteSettings).where(eq(siteSettings.key, 'auto_redirect_on_slug_change')));
  if (flag?.value === 'false') return false;

  const from = postPublicPath(input.postTypeSlug, input.oldSlug);
  const to = postPublicPath(input.postTypeSlug, input.newSlug);
  if (isReservedPath(from)) return false;

  const all = (await execAll(db.select().from(redirects))).filter((r) => !r.isRegex);
  for (const row of all) {
    const rowFrom = normalizeRedirectPath(row.fromPath);
    if (rowFrom === to) {
      await execRun(db.delete(redirects).where(eq(redirects.id, row.id)));
    } else {
      // Inbound rules may spell the old address with a trailing slash, a
      // query or the site's own host; move those on too, keeping the query.
      const moved = retargetInbound(row.toUrl, from, to);
      if (moved) await execRun(db.update(redirects).set({ toUrl: moved }).where(eq(redirects.id, row.id)));
    }
  }
  const taken = all.some((r) => normalizeRedirectPath(r.fromPath) === from);
  if (taken) {
    invalidateRedirectCache();
    return false;
  }
  try {
    // A pattern (or chain) that sends the new address back to the old one
    // would turn this auto-redirect into a loop; the owner's rule wins and
    // the old address simply answers 404 until they sort it out.
    await assertNoLoop(db, { fromPath: from, toUrl: to });
  } catch (err) {
    if (err instanceof RedirectError && err.code === 'REDIRECT_LOOP') {
      invalidateRedirectCache();
      return false;
    }
    throw err;
  }
  await execRun(
    db.insert(redirects).values({ id: randomUUID(), fromPath: from, toUrl: to, statusCode: 301, isRegex: false, hits: 0, createdAt: new Date().toISOString() })
  );
  invalidateRedirectCache();
  await clearNotFound(db, from).catch(() => {});
  return true;
}

export const MAX_REDIRECT_CSV_ROWS = 10_000;

function csvCell(value: string | number): string {
  let text = String(value);
  // Spreadsheet formula injection: a cell that starts with these is read as a formula.
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** All redirects as CSV (`from,to,status,hits,regex`); importing the file back reads the same columns. */
export async function exportRedirectsCsv(db: MayoDB): Promise<string> {
  // Oldest first, the order rules run in: importing the file back (here or on
  // another site) recreates regex rules in the same priority order.
  const { redirects } = schemaFor(db);
  const rows = await execAll(db.select().from(redirects).orderBy(asc(redirects.createdAt), asc(redirects.id)));
  const lines = rows.map((r) => [r.fromPath, r.toUrl, r.statusCode, r.hits, r.isRegex ? 'true' : 'false'].map(csvCell).join(','));
  return ['from,to,status,hits,regex', ...lines].join('\n') + '\n';
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') {
      // A quote only opens a quoted cell at the cell's start; inside an
      // unquoted cell it is an ordinary character.
      if (cell.trim() === '') { cell = ''; quoted = true; }
      else cell += ch;
    }
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
    } else cell += ch;
  }
  if (quoted) throw new RedirectError('INVALID_CSV', 'The CSV file has an unterminated quoted cell.', 400);
  row.push(cell);
  if (row.some((c) => c.trim() !== '')) rows.push(row);
  return rows;
}

export interface RedirectImportReport {
  dryRun: boolean;
  total: number;
  created: number;
  /** Exact source paths that were (or, on a dry run, would be) created, for selective cache invalidation. Capped at 51: past that the caller drops the whole cache anyway. */
  createdPaths: string[];
  /** Regex rules created; a pattern covers many paths, so the caller drops the whole page cache when this is not zero. */
  createdRegex: number;
  errors: Array<{ line: number; fromPath: string; code: string; message: string }>;
}

/**
 * Imports redirects from CSV (`from,to[,status[,regex]]`, header optional; an exported file's
 * `hits` column is read and ignored). The regex column accepts true/false, 1/0 or yes/no. Every
 * row goes through the same checks as a single create (reserved paths, pattern limits, unsafe
 * targets, loops, duplicates). With `dryRun` nothing is written.
 */
export async function importRedirectsCsv(db: MayoDB, csv: string, dryRun: boolean): Promise<RedirectImportReport> {
  let rows = parseCsv(csv.replace(/^\uFEFF/, ''));
  let firstLine = 1;
  let columns: Record<string, number> | null = null;
  // The export header, or the API's own field names (fromPath, toUrl, …).
  const headerName = (name: string): string => {
    const key = name.trim().toLowerCase().replace(/[_\-\s]/g, '');
    const aliases: Record<string, string> = {
      from: 'from', frompath: 'from', source: 'from',
      to: 'to', tourl: 'to', target: 'to', destination: 'to',
      status: 'status', statuscode: 'status', code: 'status',
      regex: 'regex', isregex: 'regex', hits: 'hits',
    };
    return aliases[key] ?? key;
  };
  if (rows[0] && headerName(rows[0][0] ?? '') === 'from') {
    columns = {};
    rows[0].forEach((name, index) => { columns![headerName(name)] = index; });
    rows = rows.slice(1);
    firstLine = 2;
  }
  if (rows.length > MAX_REDIRECT_CSV_ROWS) {
    throw new RedirectError('CSV_TOO_LARGE', `A file can hold at most ${MAX_REDIRECT_CSV_ROWS} redirects.`, 413);
  }
  const report: RedirectImportReport = { dryRun, total: rows.length, created: 0, createdPaths: [], createdRegex: 0, errors: [] };
  const seen = new Set<string>();
  const pending: LoopCandidate[] = [];
  // A dry run creates nothing, so the regex cap must count the rules already
  // stored plus the ones earlier rows of this file would add — the same total
  // the real import (createRedirect -> assertRegexRoom) enforces row by row.
  let storedRegex: number | null = null;
  const cell = (row: string[], name: string, position: number): string =>
    (row[columns ? (columns[name] ?? -1) : position] ?? '').trim();
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!.map((c) => c.trim());
    const from = cell(row, 'from', 0);
    const to = cell(row, 'to', 1);
    const code = cell(row, 'status', 2);
    // Without a header the fourth column is the regex flag, unless it is a hit count from an
    // exported file whose header was removed, in which case the flag is the fifth.
    let regexCell = cell(row, 'regex', 3);
    if (!columns && /^\d+$/.test(regexCell)) regexCell = row[4] ?? '';
    const line = i + firstLine;
    try {
      const status = code === '' ? 301 : Number(code);
      if (!(REDIRECT_STATUS_CODES as readonly number[]).includes(status)) {
        throw new RedirectError('INVALID_STATUS', `Status must be one of ${REDIRECT_STATUS_CODES.join(', ')}.`, 400);
      }
      const flag = regexCell.toLowerCase();
      if (!['', 'true', 'false', '1', '0', 'yes', 'no'].includes(flag)) {
        throw new RedirectError('INVALID_REGEX_FLAG', 'The regex column must be true or false.', 400);
      }
      const isRegex = flag === 'true' || flag === '1' || flag === 'yes';
      const { fromPath: key, groupCount } = resolveSource(from, isRegex);
      if (seen.has(key)) throw new RedirectError('REDIRECT_EXISTS', `'${key}' appears twice in the file.`, 409);
      if (dryRun) {
        const target = resolveTarget(status as RedirectStatusCode, to, '', groupCount);
        const { redirects } = schemaFor(db);
        if (await execGet(db.select({ id: redirects.id }).from(redirects).where(eq(redirects.fromPath, key)))) {
          throw new RedirectError('REDIRECT_EXISTS', `A redirect from '${key}' already exists.`, 409);
        }
        if (isRegex) {
          if (storedRegex === null) {
            storedRegex = (await execAll(db.select({ id: redirects.id }).from(redirects).where(eq(redirects.isRegex, true)))).length;
          }
          if (storedRegex + pending.filter((r) => r.isRegex).length >= MAX_REGEX_REDIRECTS) {
            throw new RedirectError('REGEX_LIMIT', `At most ${MAX_REGEX_REDIRECTS} regex redirects can exist; delete one first.`, 400);
          }
        }
        await assertNoLoop(db, { fromPath: key, toUrl: target, isRegex }, undefined, pending);
        pending.push({ fromPath: key, toUrl: target, isRegex });
      } else {
        await createRedirect(db, { fromPath: from, toUrl: to, statusCode: status as RedirectStatusCode, isRegex });
      }
      seen.add(key);
      report.created += 1;
      if (isRegex) report.createdRegex += 1;
      else if (report.createdPaths.length <= 50) report.createdPaths.push(key);
    } catch (err) {
      if (!(err instanceof RedirectError)) throw err;
      report.errors.push({ line, fromPath: from, code: err.code, message: err.message });
    }
  }
  return report;
}

// ---------------------------------------------------------------------------
// The 404 log (#118): public addresses that answered 404, counted, so the owner can turn the ones
// people still ask for into redirects. Path and counts only: no IP, user agent or referrer is kept.
//
// Recording is buffered in memory and flushed periodically, never written per request: the log is
// fed by unauthenticated visitors, so a flood of 404s must not become a flood of database queries.
// One flush writes at most MAX_NOT_FOUND_PATHS aggregated upserts plus one count (and one prune
// when over the cap), however many 404s arrived in the window. Counts are therefore approximate
// across processes and a crash loses at most one window — fine for a "missing pages" hint list.
// ---------------------------------------------------------------------------

/** Distinct missing paths kept; past this the least-hit, longest-unseen lines make room. */
export const MAX_NOT_FOUND_PATHS = 500;
/** How often buffered 404 counts are written to the database. */
export const NOT_FOUND_FLUSH_MS = 30_000;
/** Asset files a browser or bot asks for; a missing one is not a page the owner can redirect usefully. */
const ASSET_EXTENSION = /\.(?:ico|png|jpe?g|gif|svg|webp|avif|css|js|mjs|map|woff2?|ttf|otf|eot)$/i;

interface PendingNotFound {
  hits: number;
  firstSeenAt: string;
  lastSeenAt: string;
}

const pendingNotFound = new Map<string, PendingNotFound>();
let pendingTimer: ReturnType<typeof setTimeout> | null = null;
let pendingDb: MayoDB | null = null;
let flushInFlight: Promise<void> | null = null;

/** Distinct paths currently buffered in memory, not yet written (tests and diagnostics). */
export function pendingNotFoundPaths(): number {
  return pendingNotFound.size;
}

/** Drops the in-memory buffer and its timer without writing (tests; shutdown after a flush). */
export function resetNotFoundBuffer(): void {
  pendingNotFound.clear();
  if (pendingTimer) clearTimeout(pendingTimer);
  pendingTimer = null;
  pendingDb = null;
}

function scheduleNotFoundFlush(db: MayoDB): void {
  pendingDb = db;
  if (pendingTimer) return;
  pendingTimer = setTimeout(() => {
    pendingTimer = null;
    const target = pendingDb;
    if (target) flushNotFoundLog(target).catch(() => {});
  }, NOT_FOUND_FLUSH_MS);
  // Never keep the process alive just to write 404 counts.
  pendingTimer.unref?.();
}

/**
 * Counts one public 404 in the in-memory buffer; no database query runs on the request path.
 * Reserved, over-long and asset paths are skipped, and a new distinct path is dropped while the
 * buffer is full (hits for paths already buffered still count). Never throws to the caller.
 */
export async function recordNotFound(db: MayoDB, requestPath: string): Promise<void> {
  let path: string;
  try {
    path = normalizeRedirectPath(requestPath);
  } catch {
    return;
  }
  if (path.length > MAX_REDIRECT_FROM_LENGTH || UNSAFE_URL_CHARS.test(path)) return;
  if (isReservedPath(path) || ASSET_EXTENSION.test(path)) return;
  const now = new Date().toISOString();
  const buffered = pendingNotFound.get(path);
  if (buffered) {
    buffered.hits += 1;
    buffered.lastSeenAt = now;
  } else {
    if (pendingNotFound.size >= MAX_NOT_FOUND_PATHS) return;
    pendingNotFound.set(path, { hits: 1, firstSeenAt: now, lastSeenAt: now });
  }
  scheduleNotFoundFlush(db);
}

/**
 * Writes the buffered counts in one bounded batch (one upsert per distinct path, then a single
 * count and, only when over the cap, one prune). Safe to call when the buffer is empty; concurrent
 * calls share one flush. On a write failure the counts are re-buffered for the next window.
 */
export async function flushNotFoundLog(db: MayoDB): Promise<void> {
  if (flushInFlight) return flushInFlight;
  if (pendingNotFound.size === 0) return;
  const batch = new Map(pendingNotFound);
  pendingNotFound.clear();
  if (pendingTimer) clearTimeout(pendingTimer);
  pendingTimer = null;
  flushInFlight = (async () => {
    const { notFoundLog } = schemaFor(db);
    for (const [path, entry] of batch) {
      await execRun(
        db
          .insert(notFoundLog)
          .values({ path, hits: entry.hits, firstSeenAt: entry.firstSeenAt, lastSeenAt: entry.lastSeenAt })
          .onConflictDoUpdate({
            target: notFoundLog.path,
            set: { hits: sql`${notFoundLog.hits} + ${entry.hits}`, lastSeenAt: entry.lastSeenAt },
          })
      );
    }
    const [row] = await execAll(db.select({ total: count() }).from(notFoundLog));
    const excess = Number(row?.total ?? 0) - MAX_NOT_FOUND_PATHS;
    if (excess <= 0) return;
    const stale = await execAll(
      db.select({ path: notFoundLog.path }).from(notFoundLog).orderBy(asc(notFoundLog.hits), asc(notFoundLog.lastSeenAt)).limit(excess)
    );
    if (stale.length) await execRun(db.delete(notFoundLog).where(inArray(notFoundLog.path, stale.map((r) => r.path))));
  })();
  try {
    await flushInFlight;
  } catch (err) {
    // Keep the counts for the next window instead of losing them, still within the buffer cap.
    for (const [path, entry] of batch) {
      const buffered = pendingNotFound.get(path);
      if (buffered) {
        buffered.hits += entry.hits;
        if (entry.firstSeenAt < buffered.firstSeenAt) buffered.firstSeenAt = entry.firstSeenAt;
      } else if (pendingNotFound.size < MAX_NOT_FOUND_PATHS) {
        pendingNotFound.set(path, entry);
      }
    }
    if (pendingNotFound.size) scheduleNotFoundFlush(db);
    throw err;
  } finally {
    flushInFlight = null;
  }
}

/** The most-hit missing pages first (the top 100 by default); buffered counts are flushed first. */
export async function listNotFound(db: MayoDB, limit = 100) {
  // The owner opening the list is the one moment freshness matters, and this route needs
  // settings:manage, so visitors cannot use it to force writes. A failed flush still lists
  // what is stored.
  await flushNotFoundLog(db).catch(() => {});
  const { notFoundLog, posts } = schemaFor(db);
  // Fetch the whole kept log, then filter: covered or live lines must not
  // eat the caller's page.
  const stored = await execAll(
    db.select().from(notFoundLog).orderBy(desc(notFoundLog.hits), desc(notFoundLog.lastSeenAt)).limit(MAX_NOT_FOUND_PATHS)
  );
  if (stored.length === 0) return stored;
  // An address a redirect rule now covers is not missing any more, exact or
  // pattern (making an exact rule clears its line; a pattern covers many).
  const rules = await loadRedirectRules(db);
  const rows = stored.filter(
    (r) => !rules.exact.has(r.path)
      && !(r.path.length <= MAX_REGEX_MATCH_PATH_LENGTH && rules.patterns.some((rule) => rule.regex.test(r.path)))
  );
  if (rows.length === 0) return rows;
  // An address that has a live page by now is not missing any more: a redirect made from it
  // would hide that page from visitors.
  const slugs = rows.map((r) => {
    const last = r.path.split('/').pop() ?? '';
    try { return decodeURIComponent(last); } catch { return last; }
  });
  const live = await execAll(
    db.select({ type: posts.postTypeSlug, slug: posts.slug }).from(posts).where(and(inArray(posts.slug, slugs), eq(posts.status, 'published')))
  );
  const livePaths = new Set(live.map((p) => postPublicPath(p.type, p.slug)));
  return rows.filter((r) => !livePaths.has(r.path)).slice(0, Math.min(Math.max(limit, 1), 500));
}

/** Drops one log line (a redirect now covers it, or the owner dismissed it), buffered or stored. */
export async function clearNotFound(db: MayoDB, path: string): Promise<void> {
  const { notFoundLog } = schemaFor(db);
  let normalized: string;
  try {
    normalized = normalizeRedirectPath(path);
  } catch {
    return;
  }
  pendingNotFound.delete(normalized);
  await execRun(db.delete(notFoundLog).where(eq(notFoundLog.path, normalized)));
}

/** Empties the 404 log, buffered counts included. */
export async function clearAllNotFound(db: MayoDB): Promise<void> {
  resetNotFoundBuffer();
  await execRun(db.delete(schemaFor(db).notFoundLog));
}
