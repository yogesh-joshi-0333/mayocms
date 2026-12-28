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
  patterns = next;
}

export function getDeveloperRoutePatterns(): DeveloperRoutePattern[] {
  return patterns;
}

const segments = (path: string) => path.split('/').slice(1);

/** `/products/:slug` and `/products/:id` are the same route shape. */
export const routeShapeKey = (path: string) => segments(path).map((s) => (s.startsWith(':') ? ':' : s.toLowerCase())).join('/');

/** True when both patterns can match one URL. Express syntax other than `:param` (`*splat`, `{opt}`) counts as "matches the rest". */
export function patternsOverlap(a: string, b: string): boolean {
  const sa = segments(a);
  const sb = segments(b);
  for (let i = 0; i < Math.max(sa.length, sb.length); i++) {
    const x = sa[i];
    const y = sb[i];
    if ((x && /[*{(]/.test(x)) || (y && /[*{(]/.test(y))) return true;
    if (x === undefined || y === undefined) return false;
    if (!x.startsWith(':') && !y.startsWith(':') && x.toLowerCase() !== y.toLowerCase()) return false;
  }
  return true;
}
