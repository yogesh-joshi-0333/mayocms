/**
 * @module services/routes/developer-patterns.ts
 * @description The developer routes (`routes.ts`) currently loaded, in a leaf module so
 * no-code routes and plugin pages can refuse paths a developer route already answers
 * without import cycles through `site-app.ts`. Also the shared path-shape helpers.
 */

export interface DeveloperRoutePattern {
  method: string;
  path: string;
  name?: string;
}

let patterns: DeveloperRoutePattern[] = [];

export function setDeveloperRoutePatterns(next: DeveloperRoutePattern[]): void {
  // Copies in and out: a caller mutating its array (or the one it got back) must not
  // quietly rewrite which paths count as already answered.
  patterns = (Array.isArray(next) ? next : [])
    .filter((r) => r && typeof r.method === 'string' && typeof r.path === 'string' && r.path.startsWith('/'))
    .map((r) => ({ method: r.method.toUpperCase(), path: r.path, ...(typeof r.name === 'string' && r.name ? { name: r.name } : {}) }));
}

export function getDeveloperRoutePatterns(): DeveloperRoutePattern[] {
  return patterns.map((r) => ({ ...r }));
}

const segments = (path: string) => {
  const clean = path.length > 1 ? path.replace(/\/+$/, '') : path;
  return clean.split('/').slice(1).filter((s, i, all) => !(all.length === 1 && s === ''));
};

/** `/products/:slug` and `/products/:id` are the same route shape; an optional or constrained parameter is not. */
export const routeShapeKey = (path: string) =>
  segments(path)
    .map((s) => {
      if (!s.startsWith(':')) return s.toLowerCase();
      const suffix = /[?+*]$/.test(s) ? s.at(-1) : '';
      return s.includes('(') ? `:(${suffix}` : `:${suffix}`;
    })
    .join('/');

/** True when both patterns can match one URL. Express syntax other than `:param` (`*splat`, `{opt}`) counts as "matches the rest". */
export function patternsOverlap(a: string, b: string): boolean {
  const sa = segments(a);
  const sb = segments(b);
  for (let i = 0; i < Math.max(sa.length, sb.length); i++) {
    const x = sa[i];
    const y = sb[i];
    if ((x && /[*{(]/.test(x)) || (y && /[*{(]/.test(y))) return true;
    if (x === undefined || y === undefined) {
      // Only an optional parameter (`:id?`) can be absent and still match.
      const rest = (x === undefined ? sb : sa).slice(i);
      return rest.length > 0 && rest.every((s) => s.startsWith(':') && s.endsWith('?'));
    }
    if (!x.startsWith(':') && !y.startsWith(':') && x.toLowerCase() !== y.toLowerCase()) return false;
  }
  return true;
}
