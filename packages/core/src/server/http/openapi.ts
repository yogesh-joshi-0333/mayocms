/**
 * @module openapi.ts
 * @description Builds the OpenAPI 3.1 description of the REST API (`/api/v1/*`) by reading the
 * route declarations in `src/server/routes`. The result is committed as `openapi/openapi.json`
 * and served at `GET /api/openapi.json`. A unit test regenerates it and fails when the committed
 * file is out of date (run `npm run openapi:gen -w mayocms` to refresh it).
 *
 * Request bodies are named after the zod schema the handler parses (`x-request-schema`).
 */

import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { API_VERSION } from './api-version.js';

const HERE = dirname(fileURLToPath(import.meta.url));

/** Route file (relative to `src/server`) -> path prefix under `/api/v1`. */
export const ROUTE_MOUNTS: Record<string, string> = {
  'routes/api.ts': '',
  'routes/setup.ts': '/setup',
  'routes/auth.ts': '/auth',
  'routes/settings.ts': '/settings',
  'routes/users.ts': '/users',
  'routes/schema.ts': '/schema',
  'routes/content-dynamic.ts': '/content',
  'routes/models.ts': '/models',
  'routes/taxonomies.ts': '/taxonomies',
  'routes/comments.ts': '/comments',
  'routes/menus.ts': '/menus',
  'routes/customizer.ts': '/customizer',
  'routes/redirects.ts': '/redirects',
  'routes/no-code-routes.ts': '/routes',
  'routes/tools.ts': '/tools',
  'routes/import-generic.ts': '/tools',
  'routes/webhooks.ts': '/webhooks',
  'routes/payments.ts': '/payments',
  'routes/downloads.ts': '/downloads',
  'routes/search.ts': '/search',
  'routes/mcp.ts': '/mcp',
  'routes/ai.ts': '/ai',
  'routes/media.ts': '/media',
  'routes/themes.ts': '/themes',
  'routes/design.ts': '/design',
  'routes/plugins.ts': '/plugins',
  'routes/marketplace.ts': '/marketplace',
  'routes/audit.ts': '/audit',
  '../plugins/form-builder/index.ts': '/forms',
};

/** Route files that are deliberately not part of `/api/v1` (own surface). */
export const ROUTE_FILES_EXCLUDED = ['routes/wp-v2.ts'];

export interface OpenApiDoc {
  openapi: string;
  info: Record<string, unknown>;
  paths: Record<string, Record<string, Record<string, unknown>>>;
  [key: string]: unknown;
}

const ROUTE_RE = /\brouter\.(get|post|put|patch|delete)\(\s*(['"`])([^'"`]*)\2/g;

function toOpenApiPath(prefix: string, path: string): string {
  const full = `/api/v1${prefix}${path === '/' ? '' : path}` || '/api/v1';
  return full.replace(/:([A-Za-z0-9_]+)/g, '{$1}');
}

function paramsOf(path: string): Array<Record<string, unknown>> {
  return [...path.matchAll(/\{([^}]+)\}/g)].map((m) => ({
    name: m[1],
    in: 'path',
    required: true,
    schema: { type: 'string' },
  }));
}

/** Pulls the summary from a `//` comment sitting directly above the route. */
function summaryAbove(src: string, index: number): string | undefined {
  const lines = src.slice(0, index).split('\n');
  lines.pop(); // current line (indentation before `router.`)
  const out: string[] = [];
  while (lines.length) {
    const line = (lines.pop() as string).trim();
    if (!line.startsWith('//')) break;
    out.unshift(line.replace(/^\/\/\s?/, ''));
  }
  const text = out.join(' ').trim();
  return text || undefined;
}

/** The permission names a piece of source asks for. */
function permissionsIn(src: string): string[] {
  return [
    ...[...src.matchAll(/requirePermission\(\s*['"]([^'"]+)['"]/g)].map((x) => x[1] as string),
    ...[...src.matchAll(/requireAnyPermission\(\s*\[([^\]]+)\]/g)].flatMap((x) =>
      [...(x[1] as string).matchAll(/['"]([^'"]+)['"]/g)].map((y) => y[1] as string)
    ),
  ];
}

export function buildOpenApi(serverDir: string = join(HERE, '..')): OpenApiDoc {
  const paths: OpenApiDoc['paths'] = {};
  const tags = new Set<string>();
  const files = Object.keys(ROUTE_MOUNTS).sort();

  for (const file of files) {
    const src = readFileSync(join(serverDir, file), 'utf8');
    const prefix = ROUTE_MOUNTS[file];
    const tag = prefix === '' ? 'system' : prefix.slice(1);
    const hits = [...src.matchAll(ROUTE_RE)];
    // Guards for every route below them, and lists of guards kept under a name (`const superAdminOnly = [...]`).
    const shared = [...src.matchAll(/\brouter\.use\((.*)/g)];
    const named = [...src.matchAll(/\bconst (\w+) = (\[requirePermission\(.*)/g)];
    hits.forEach((m, i) => {
      const method = m[1];
      const rawPath = m[3];
      const end = hits[i + 1]?.index ?? src.length;
      const own = src.slice(m.index as number, end).split(/\brouter\.use\(/)[0] as string;
      const block = [
        own,
        ...shared.filter((u) => u.index < (m.index as number)).map((u) => u[1]),
        ...named.filter((n) => new RegExp(`\\b${n[1]}\\b`).test(own)).map((n) => n[2]),
      ].join('\n');
      const path = toOpenApiPath(prefix, rawPath);
      const perm = permissionsIn(block);
      const needsAuth = perm.length > 0 || /\brequireAuth\b|\brequireRole\b/.test(block);
      const body = block.match(/(\w+Schema)\.(?:safeParse|parse)\(\s*req\.body/);
      const upload = /\breq\.file\b/.test(own);
      const creates = /\bstatus\(201\)|\bsendOk\([^;]*, 201\)/.test(own);
      const answersOk = !creates || /\bstatus\(200\)/.test(own);
      const query = block.match(/(\w+Schema)\.(?:safeParse|parse)\(\s*req\.query/);
      const op: Record<string, unknown> = {
        operationId: `${method}_${path.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '')}`,
        tags: [tag],
        parameters: [...paramsOf(path)],
        responses: {
          ...(answersOk ? { '200': { description: 'Success. Body is `{ success: true, data, meta }`.' } } : {}),
          ...(creates ? { '201': { description: 'Created. Body is `{ success: true, data, meta }`.' } } : {}),
          default: { description: 'Error. Body is `{ success: false, error: { code, message } }`.' },
        },
      };
      const summary = summaryAbove(src, m.index as number);
      if (summary) op.summary = summary;
      if (needsAuth) op.security = [{ sessionCookie: [] }, { appPassword: [] }, { apiToken: [] }];
      else if (/optionalAuth\(/.test(block)) op.security = [{}, { sessionCookie: [] }, { appPassword: [] }, { apiToken: [] }];
      if (perm.length) op['x-permissions'] = [...new Set(perm)];
      if (upload) {
        op.requestBody = { content: { 'multipart/form-data': { schema: { type: 'object', properties: { file: { type: 'string', format: 'binary' } } } } } };
      } else if (body || method === 'put' || method === 'patch' || (method !== 'get' && /\breq\.body\b/.test(own))) {
        op.requestBody = { content: { 'application/json': { schema: { type: 'object' } } } };
      }
      if (body) op['x-request-schema'] = body[1];
      if (query) op['x-query-schema'] = query[1];
      tags.add(tag);
      (paths[path] ??= {})[method] = op;
    });
  }

  const sorted: OpenApiDoc['paths'] = {};
  for (const p of Object.keys(paths).sort()) sorted[p] = paths[p];

  return {
    openapi: '3.1.0',
    info: {
      title: 'Mayo REST API',
      version: API_VERSION,
      description:
        'Generated from the route declarations. Responses use the envelope `{ success, data, meta }`; errors use `{ success: false, error }`.',
      license: { name: 'MIT' },
    },
    servers: [{ url: '/' }],
    tags: [...tags].sort().map((name) => ({ name })),
    paths: sorted,
    components: {
      securitySchemes: {
        sessionCookie: { type: 'apiKey', in: 'cookie', name: 'mayo_session', description: 'Name comes from SESSION_COOKIE_NAME (default mayo_session).' },
        appPassword: { type: 'http', scheme: 'basic', description: 'Application password (optionally scoped)' },
        apiToken: { type: 'http', scheme: 'bearer', description: 'Scoped Bearer API token (mayo_pat_…); missing scope answers 403 TOKEN_SCOPE' },
      },
    },
  };
}

export function openApiJson(doc: OpenApiDoc): string {
  return `${JSON.stringify(doc, null, 2)}\n`;
}

/** Location of the committed spec relative to the package root. */
export const OPENAPI_FILE = join(HERE, '..', '..', '..', 'openapi', 'openapi.json');

const esc = (s: unknown): string =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);

/**
 * A single static HTML page that lists every operation of the spec, grouped by tag.
 * No script and no outside file, so it works offline and under a strict CSP.
 */
export function renderApiExplorer(doc: OpenApiDoc): string {
  const byTag = new Map<string, string[]>();
  for (const [path, methods] of Object.entries(doc.paths)) {
    for (const [method, op] of Object.entries(methods)) {
      const tag = ((op.tags as string[] | undefined)?.[0]) ?? 'other';
      const perms = (op['x-permissions'] as string[] | undefined)?.join(', ');
      const bits = [
        (op.security as object[] | undefined)?.every((s) => Object.keys(s).length > 0) ? '<span class="b">auth</span>' : '<span class="b o">public</span>',
        perms ? `<span class="b">${esc(perms)}</span>` : '',
        op['x-request-schema'] ? `<span class="b">body: ${esc(op['x-request-schema'])}</span>` : '',
      ].join(' ');
      const row = `<li id="${esc(op.operationId)}"><code class="m ${esc(method)}">${esc(method.toUpperCase())}</code> <code>${esc(path)}</code> ${bits}${
        op.summary ? `<div class="s">${esc(op.summary)}</div>` : ''
      }</li>`;
      (byTag.get(tag) ?? byTag.set(tag, []).get(tag)!).push(row);
    }
  }
  const sections = [...byTag.keys()]
    .sort()
    .map((t) => `<section><h2 id="tag-${esc(t)}">${esc(t)}</h2><ul>${byTag.get(t)!.join('')}</ul></section>`)
    .join('');
  const nav = [...byTag.keys()].sort().map((t) => `<a href="#tag-${esc(t)}">${esc(t)}</a>`).join(' · ');
  const info = doc.info as { title?: string; version?: string; description?: string };
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(info.title)} ${esc(info.version)}</title><style>body{font:15px/1.5 system-ui,sans-serif;max-width:60rem;margin:2rem auto;padding:0 1rem;color:#1b1b1f}ul{list-style:none;padding:0}li{padding:.4rem 0;border-bottom:1px solid #e5e5ea}.m{display:inline-block;min-width:4.5rem;font-weight:700}.get{color:#0a7d3c}.post{color:#0b5cad}.put,.patch{color:#a15c00}.delete{color:#b3261e}.b{font-size:12px;background:#eef;border-radius:4px;padding:1px 6px}.o{background:#efe}.s{color:#555;font-size:13px;margin-left:5rem}nav{margin:1rem 0}</style></head><body><h1>${esc(info.title)} <small>v${esc(info.version)}</small></h1><p>${esc(info.description)} Raw description: <a href="/api/v1/openapi.json">/api/v1/openapi.json</a></p><nav>${nav}</nav>${sections}</body></html>`;
}
