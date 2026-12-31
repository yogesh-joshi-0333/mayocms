/**
 * @module http/method-not-allowed.ts
 * @description 405 for a known `/api/v1` address called with the wrong method
 * (QA5): the committed OpenAPI inventory is the route list, so the answer can
 * name the allowed methods in `Allow`. An address no template matches stays
 * 404; dynamic plugin routes are not in the inventory and keep their 404.
 */

export interface RouteTemplate {
  /** e.g. `/api/v1/tools/jobs/{id}` */
  path: string;
  methods: string[];
}

export function templatesFromOpenApi(doc: { paths?: Record<string, Record<string, unknown>> }): RouteTemplate[] {
  return Object.entries(doc.paths ?? {}).map(([path, methods]) => ({
    path,
    methods: Object.keys(methods).map((m) => m.toUpperCase()).sort(),
  }));
}

function matches(template: string, path: string): boolean {
  const t = template.split('/').filter(Boolean);
  const p = path.split('/').filter(Boolean);
  if (t.length !== p.length) return false;
  return t.every((seg, i) => (seg.startsWith('{') && seg.endsWith('}')) || seg === p[i]);
}

/**
 * The allowed methods when `path` is a known address but `method` is not one
 * of them; null when the address is unknown or the method is allowed
 * (HEAD counts as GET, as Express answers it from the GET handler).
 */
export function allowedMethodsFor(templates: RouteTemplate[], method: string, path: string): string[] | null {
  const clean = path.length > 1 ? path.replace(/\/+$/, '') : path;
  const allowed = new Set<string>();
  for (const t of templates) {
    if (matches(t.path, clean)) for (const m of t.methods) allowed.add(m);
  }
  if (allowed.size === 0) return null;
  const wanted = method.toUpperCase() === 'HEAD' ? 'GET' : method.toUpperCase();
  if (allowed.has(wanted)) return null;
  if (allowed.has('GET')) allowed.add('HEAD');
  return [...allowed].sort();
}
