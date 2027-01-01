/**
 * @module services/routes/developer-patterns.ts
 * @description The developer routes (`routes.ts`) currently loaded, in a leaf module so
 * no-code routes and plugin pages can refuse paths a developer route already answers
 * without import cycles through `site-app.ts`. Also the shared path-shape helpers:
 * whether two patterns can match one URL (`patternsOverlap`) and whether an earlier
 * pattern answers every URL a later one can (`patternCovers`, the shadow test the
 * unified route table reports). A developer route's `where` patterns travel with it,
 * so a numeric-only route is not reported as answering a slug address it falls
 * through on.
 */

export interface WherePattern {
  source: string;
  flags: string;
}

export interface DeveloperRoutePattern {
  method: string;
  path: string;
  name?: string;
  /** `where` param patterns from routes.ts, keyed by param name. */
  where?: Record<string, WherePattern>;
}

let patterns: DeveloperRoutePattern[] = [];

const copyWhere = (where: unknown): Record<string, WherePattern> | undefined => {
  if (!where || typeof where !== 'object' || Array.isArray(where)) return undefined;
  const out: Record<string, WherePattern> = {};
  for (const [param, pattern] of Object.entries(where as Record<string, unknown>)) {
    const p = pattern as { source?: unknown; flags?: unknown } | null;
    if (p && typeof p.source === 'string' && p.source.length <= 500) {
      out[param] = { source: p.source, flags: typeof p.flags === 'string' ? p.flags.replace(/[^imsuy]/g, '') : '' };
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
};

export function setDeveloperRoutePatterns(next: DeveloperRoutePattern[]): void {
  // Copies in and out: a caller mutating its array (or the one it got back) must not
  // quietly rewrite which paths count as already answered.
  patterns = (Array.isArray(next) ? next : [])
    .filter((r) => r && typeof r.method === 'string' && typeof r.path === 'string' && r.path.startsWith('/'))
    .map((r) => {
      const where = copyWhere(r.where);
      return {
        method: r.method.toUpperCase(),
        path: r.path,
        ...(typeof r.name === 'string' && r.name ? { name: r.name } : {}),
        ...(where ? { where } : {}),
      };
    });
}

export function getDeveloperRoutePatterns(): DeveloperRoutePattern[] {
  return patterns.map((r) => ({ ...r, ...(r.where ? { where: copyWhere(r.where) } : {}) }));
}

const segments = (path: string) => {
  // Express 5 optional groups (`/items{/:id}`) become optional segments, marked
  // with a leading `?` the segment parser understands; legacy `:id?` stays.
  const marked = path.replace(/\{\//g, '/?').replace(/[{}]/g, '');
  const clean = marked.length > 1 ? marked.replace(/\/+$/, '') : marked;
  return clean.split('/').slice(1).filter((s, i, all) => !(all.length === 1 && s === ''));
};

/**
 * `/products/:slug` and `/products/:id` are the same route shape; an optional or
 * constrained parameter is not, and two different constraints are different shapes
 * (`:id(\d+)` does not answer what `:slug([a-z]+)` does).
 */
export const routeShapeKey = (path: string) =>
  segments(path)
    .map((s) => {
      if (!s.includes(':')) return s.toLowerCase();
      const optional = s.startsWith('?') ? '?' : '';
      s = optional ? s.slice(1) : s;
      return s
        .toLowerCase()
        .replace(/:([a-z_][a-z0-9_]*)(\((?:[^()]|\([^()]*\))*\))?([?+*])?/g, (_m, _name: string, constraint?: string, suffix?: string) =>
          constraint ? `:(${constraint.slice(1, -1)})${suffix ?? optional}` : `:${suffix ?? optional}`
        );
    })
    .join('/');

// ---------------------------------------------------------------------------------------------
// Segment model: literal, whole-segment param (`:id`, `:id?`, `:id(\d+)`), mixed
// (`:slug.md`, `sitemap-:page.xml`) and wildcard (`*`, `*splat`).

interface Segment {
  raw: string;
  kind: 'literal' | 'param' | 'mixed' | 'wildcard';
  /** Param name for param/mixed segments (first param of a mixed segment). */
  name?: string;
  optional: boolean;
  /** Inline constraint source from `:id(\d+)`, when present. */
  constraint?: string;
  /** Literal text before/after the param of a mixed segment. */
  prefix: string;
  suffix: string;
}

const PARAM_RE = /:([A-Za-z_][A-Za-z0-9_]*)(\((?:[^()]|\([^()]*\))*\))?([?+*])?/;

function parseSegment(input: string): Segment {
  const groupOptional = input.startsWith('?');
  const raw = groupOptional ? input.slice(1) : input;
  if (raw === '*' || /^\*[A-Za-z_][A-Za-z0-9_]*$/.test(raw)) {
    return { raw, kind: 'wildcard', optional: groupOptional, prefix: '', suffix: '' };
  }
  const m = PARAM_RE.exec(raw);
  if (!m) return { raw, kind: 'literal', optional: groupOptional, prefix: raw, suffix: '' };
  const prefix = raw.slice(0, m.index);
  const suffix = raw.slice(m.index + m[0].length);
  const whole = prefix === '' && suffix === '';
  return {
    raw,
    kind: whole ? 'param' : 'mixed',
    name: m[1],
    optional: groupOptional || m[3] === '?',
    ...(m[2] ? { constraint: m[2].slice(1, -1) } : {}),
    prefix,
    suffix,
  };
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Regex one segment matches, with its `where`/inline constraint applied. Null when it cannot be built. */
function segmentRegex(seg: Segment, where?: Record<string, WherePattern>): RegExp | null {
  const constraint = seg.constraint
    ? { source: seg.constraint, flags: '' }
    : seg.name && where?.[seg.name]
      ? where[seg.name]
      : undefined;
  try {
    if (seg.kind === 'literal') return new RegExp(`^${escapeRegExp(seg.raw)}$`, 'i');
    if (seg.kind === 'wildcard') return /^.*$/;
    const param = constraint ? `(?:${constraint.source})` : '[^/]+';
    const flags = constraint ? constraint.flags.replace(/[gy]/g, '') : '';
    return new RegExp(`^${escapeRegExp(seg.prefix)}${param}${escapeRegExp(seg.suffix)}$`, flags.includes('i') ? flags : `${flags}i`);
  } catch {
    return null;
  }
}

/** The constraint a param segment carries (inline or `where`), as a comparable key. */
function constraintKey(seg: Segment, where?: Record<string, WherePattern>): string | null {
  if (seg.constraint) return seg.constraint;
  const w = seg.name ? where?.[seg.name] : undefined;
  return w ? `${w.source}/${w.flags.replace(/[gy]/g, '')}` : null;
}

/** True when segment `a` matches every value segment `b` can match. */
function segmentCovers(a: Segment, b: Segment, whereA?: Record<string, WherePattern>, whereB?: Record<string, WherePattern>): boolean {
  if (a.kind === 'wildcard') return true;
  if (b.kind === 'wildcard') return false;
  if (a.kind === 'literal') return b.kind === 'literal' && a.raw.toLowerCase() === b.raw.toLowerCase();
  if (b.kind === 'literal') {
    const re = segmentRegex(a, whereA);
    return re !== null && re.test(b.raw);
  }
  // Both carry a param. An unconstrained whole param answers any one segment.
  if (a.kind === 'param' && !constraintKey(a, whereA)) return true;
  // Otherwise only the same template with the same constraint is provably covered:
  // `:slug.md` covers `:name.md`, `:id(\d+)` covers `:n(\d+)`, neither covers `:slug`.
  return (
    a.prefix.toLowerCase() === b.prefix.toLowerCase() &&
    a.suffix.toLowerCase() === b.suffix.toLowerCase() &&
    constraintKey(a, whereA) === constraintKey(b, whereB)
  );
}

/** True when segments `a` and `b` can both match one value. */
function segmentOverlaps(a: Segment, b: Segment, whereA?: Record<string, WherePattern>, whereB?: Record<string, WherePattern>): boolean {
  if (a.kind === 'wildcard' || b.kind === 'wildcard') return true;
  if (a.kind === 'literal' && b.kind === 'literal') return a.raw.toLowerCase() === b.raw.toLowerCase();
  if (a.kind === 'literal' || b.kind === 'literal') {
    const [pattern, literal, where] = a.kind === 'literal' ? [b, a, whereB] : [a, b, whereA];
    const re = segmentRegex(pattern, where);
    // An unbuildable constraint is treated as matching, never as proof of no overlap.
    return re === null || re.test(literal.raw);
  }
  // Two params: different literal affixes that cannot both hold (`:slug.md` vs
  // `:name.txt`) do not overlap; anything else is assumed to share a value.
  if (a.suffix && b.suffix && a.suffix.toLowerCase() !== b.suffix.toLowerCase()) {
    const [short, long] = a.suffix.length < b.suffix.length ? [a.suffix, b.suffix] : [b.suffix, a.suffix];
    if (!long.toLowerCase().endsWith(short.toLowerCase())) return false;
  }
  if (a.prefix && b.prefix && a.prefix.toLowerCase() !== b.prefix.toLowerCase()) {
    const [short, long] = a.prefix.length < b.prefix.length ? [a.prefix, b.prefix] : [b.prefix, a.prefix];
    if (!long.toLowerCase().startsWith(short.toLowerCase())) return false;
  }
  return true;
}

type Where = Record<string, WherePattern> | undefined;

/** True when every URL pattern `b` matches is also matched by pattern `a`. */
export function patternCovers(a: string, b: string, whereA?: Where, whereB?: Where): boolean {
  const cover = (as: Segment[], bs: Segment[]): boolean => {
    if (as.length === 0) return bs.length === 0;
    if (as[0]!.kind === 'wildcard') return true;
    if (bs.length === 0) return as.every((s) => s.optional);
    if (bs[0]!.kind === 'wildcard') return false;
    if (segmentCovers(as[0]!, bs[0]!, whereA, whereB) && cover(as.slice(1), bs.slice(1))) return true;
    // An optional segment of `a` may simply be absent.
    if (as[0]!.optional && cover(as.slice(1), bs)) return true;
    return false;
  };
  const as = segments(a).map(parseSegment);
  const bs = segments(b).map(parseSegment);
  // Every URL `b` matches must be covered, so each optional segment of `b` is
  // tried both present and absent (`/items` does not cover `/items/:id?`).
  const optionalCount = bs.filter((s) => s.optional).length;
  if (optionalCount > 6) return routeShapeKey(a) === routeShapeKey(b);
  let variants: Segment[][] = [[]];
  for (const seg of bs) {
    variants = variants.flatMap((v) => (seg.optional ? [v, [...v, { ...seg, optional: false }]] : [[...v, seg]]));
  }
  return variants.every((variant) => cover(as, variant));
}

/** True when both patterns can match one URL. */
export function patternsOverlap(a: string, b: string, whereA?: Where, whereB?: Where): boolean {
  const overlap = (as: Segment[], bs: Segment[]): boolean => {
    if (as.length === 0) return bs.every((s) => s.optional || s.kind === 'wildcard');
    if (bs.length === 0) return as.every((s) => s.optional || s.kind === 'wildcard');
    if (as[0]!.kind === 'wildcard' || bs[0]!.kind === 'wildcard') return true;
    if (segmentOverlaps(as[0]!, bs[0]!, whereA, whereB) && overlap(as.slice(1), bs.slice(1))) return true;
    if (as[0]!.optional && overlap(as.slice(1), bs)) return true;
    if (bs[0]!.optional && overlap(as, bs.slice(1))) return true;
    return false;
  };
  return overlap(segments(a).map(parseSegment), segments(b).map(parseSegment));
}
