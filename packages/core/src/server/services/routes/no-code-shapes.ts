/**
 * @module services/routes/no-code-shapes.ts
 * @description Leaf registry of the GET paths no-code routes (Admin → Routes) currently answer,
 * so plugin pages can refuse a path a no-code route already serves (no-code routes run first,
 * so the plugin page would be shadowed) without an import cycle through no-code-routes.ts.
 * Populated by listNoCodeRoutes(); app.ts loads it once before plugins activate at boot.
 */

import { patternCovers } from './developer-patterns.js';

let getPaths: string[] = [];

export function setNoCodeGetPaths(paths: string[]): void {
  getPaths = [...paths];
}

/** The no-code GET path that answers every address `path` can (`/courses/:slug` vs `/courses/intro`), or null. */
export function noCodeGetConflict(path: string): string | null {
  return getPaths.find((p) => patternCovers(p, path)) ?? null;
}
