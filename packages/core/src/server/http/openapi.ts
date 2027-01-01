/**
 * @module openapi.ts
 * @description Builds the OpenAPI 3.1 description of the REST API (`/api/v1/*`) by reading the
 * route declarations in `src/server/routes`. The result is committed as `openapi/openapi.json`
 * and served at `GET /api/openapi.json`. A unit test regenerates it and fails when the committed
 * file is out of date (run `npm run openapi:gen -w mayocms` to refresh it).
 *
 * Request bodies and query parameters carry the field schema extracted from the zod
 * object schema the handler parses (`x-request-schema` / `x-query-schema` name it);
 * responses reference the shared Envelope/ErrorEnvelope components.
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
  'routes/notifications.ts': '/notifications',
  'routes/menus.ts': '/menus',
  'routes/widgets.ts': '/widgets',
  'routes/customizer.ts': '/customizer',
  'routes/redirects.ts': '/redirects',
  'routes/no-code-routes.ts': '/routes',
  'routes/tools.ts': '/tools',
  'routes/import-generic.ts': '/tools',
  'routes/embed.ts': '/embed',
  'routes/editor-patterns.ts': '/editor-patterns',
  'routes/content-views.ts': '/content-views',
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


type JsonSchema = Record<string, unknown>;

/** Balanced `{...}` starting at `start` (which must be `{`), honouring strings and comments. */
function balanced(src: string, start: number): string | null {
  let depth = 0;
  for (let i = start; i < src.length; i++) {
    const c = src[i] as string;
    if (c === "'" || c === '"' || c === '`') {
      i++;
      while (i < src.length && src[i] !== c) { if (src[i] === '\\') i++; i++; }
    } else if (c === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') i++;
    } else if (c === '/' && src[i + 1] === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++;
      i++;
    } else if (c === '{' || c === '(' || c === '[') depth++;
    else if (c === '}' || c === ')' || c === ']') { depth--; if (depth === 0) return src.slice(start, i + 1); }
  }
  return null;
}

/** Top-level `key: value` entries of an object literal body (without the outer braces). */
function topLevelEntries(body: string): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  let depth = 0;
  let start = 0;
  const flush = (end: number) => {
    const part = body.slice(start, end).trim();
    const m = part.match(/^['"]?([A-Za-z_$][A-Za-z0-9_$]*)['"]?\s*:\s*([\s\S]+)$/);
    if (m) out.push([m[1] as string, (m[2] as string).trim()]);
  };
  for (let i = 0; i < body.length; i++) {
    const c = body[i] as string;
    if (c === "'" || c === '"' || c === '`') {
      i++;
      while (i < body.length && body[i] !== c) { if (body[i] === '\\') i++; i++; }
    } else if (c === '{' || c === '(' || c === '[') depth++;
    else if (c === '}' || c === ')' || c === ']') depth--;
    else if (c === ',' && depth === 0) { flush(i); start = i + 1; }
  }
  flush(body.length);
  return out;
}

/** Best-effort JSON Schema for one zod field expression; `{}` when the shape is not recognised. */
function fieldSchema(expr: string): JsonSchema {
  const e = expr.trim();
  const nullable = /\.nullable\s*\(/.test(e);
  const withNull = (s: JsonSchema): JsonSchema =>
    nullable && typeof s.type === 'string' ? { ...s, type: [s.type, 'null'] } : s;
  const obj = e.match(/^z\.object\s*\(\s*\{/);
  if (obj) {
    const lit = balanced(e, e.indexOf('{'));
    if (lit) return withNull(objectSchema(lit));
  }
  const arr = e.match(/^z\.array\s*\(/);
  if (arr) {
    const inner = e.slice(e.indexOf('(') + 1);
    return withNull({ type: 'array', items: fieldSchema(inner) });
  }
  const en = e.match(/^z\.enum\s*\(\s*\[([^\]]*)\]/);
  if (en) return withNull({ type: 'string', enum: [...(en[1] as string).matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1]) });
  const lit2 = e.match(/^z\.literal\s*\(\s*(['"][^'"]*['"]|-?\d+(?:\.\d+)?|true|false)/);
  if (lit2) {
    const raw = lit2[1] as string;
    return { const: raw.startsWith("'") || raw.startsWith('"') ? raw.slice(1, -1) : raw === 'true' ? true : raw === 'false' ? false : Number(raw) };
  }
  if (/^z\.(?:coerce\.)?string\s*\(/.test(e)) {
    const s: JsonSchema = { type: 'string' };
    if (/\.email\s*\(/.test(e)) s.format = 'email';
    else if (/\.uuid\s*\(/.test(e)) s.format = 'uuid';
    else if (/\.datetime\s*\(/.test(e)) s.format = 'date-time';
    else if (/\.url\s*\(/.test(e)) s.format = 'uri';
    const max = e.match(/\.max\s*\(\s*(\d+)\s*\)/);
    if (max) s.maxLength = Number(max[1]);
    return withNull(s);
  }
  if (/^z\.(?:coerce\.)?number\s*\(/.test(e)) return withNull({ type: /\.int\s*\(/.test(e) ? 'integer' : 'number' });
  if (/^z\.(?:coerce\.)?boolean\s*\(/.test(e)) return withNull({ type: 'boolean' });
  if (/^z\.record\s*\(/.test(e)) return withNull({ type: 'object', additionalProperties: true });
  if (/^z\.unknown\s*\(|^z\.any\s*\(/.test(e)) return {};
  return {};
}

function objectSchema(literal: string): JsonSchema {
  const properties: Record<string, JsonSchema> = {};
  const required: string[] = [];
  for (const [key, expr] of topLevelEntries(literal.slice(1, -1))) {
    properties[key] = fieldSchema(expr);
    if (!/\.(?:optional|default)\s*\(/.test(expr)) required.push(key);
  }
  return { type: 'object', properties, ...(required.length ? { required } : {}), additionalProperties: true };
}

/**
 * Field schemas for the zod object schemas declared in one route file:
 * `const XSchema = z.object({...})`, plus `.partial()`, `.extend({...})`,
 * `.omit({...})` and `.pick({...})` derived from a schema in the same file.
 * Anything else is left out rather than guessed.
 */
export function extractZodObjectSchemas(src: string): Map<string, JsonSchema> {
  const out = new Map<string, JsonSchema>();
  for (const m of src.matchAll(/\bconst\s+(\w+Schema)\s*=\s*z\s*\.\s*object\s*\(\s*(\{)/g)) {
    const lit = balanced(src, (m.index as number) + m[0].length - 1);
    if (lit) out.set(m[1] as string, objectSchema(lit));
  }
  for (const m of src.matchAll(/\bconst\s+(\w+Schema)\s*=\s*(\w+Schema)/g)) {
    const base = out.get(m[2] as string);
    if (!base || m[1] === m[2]) continue;
    let props = { ...(base.properties as Record<string, JsonSchema>) };
    let required = [...((base.required as string[] | undefined) ?? [])];
    // Walk the .partial()/.omit({...})/.pick({...})/.extend({...}) chain.
    let rest = src.slice((m.index as number) + m[0].length);
    let steps = 0;
    for (;;) {
      const step = rest.match(/^\s*\.(partial|omit|pick|extend)\s*\(/);
      if (!step) break;
      const open = rest.indexOf('(', step[0].length - 1);
      const arg = balanced(rest, open);
      if (!arg) break;
      const inner = arg.slice(1, -1).trim();
      const keys = inner.startsWith('{') ? topLevelEntries(inner.slice(1, -1)).map(([k]) => k) : [];
      if (step[1] === 'partial') required = [];
      else if (step[1] === 'omit') { for (const k of keys) delete props[k]; required = required.filter((k) => !keys.includes(k)); }
      else if (step[1] === 'pick') { props = Object.fromEntries(Object.entries(props).filter(([k]) => keys.includes(k))); required = required.filter((k) => keys.includes(k)); }
      else if (step[1] === 'extend' && inner.startsWith('{')) {
        const extra = objectSchema(inner);
        props = { ...props, ...(extra.properties as Record<string, JsonSchema>) };
        required = [...new Set([...required, ...((extra.required as string[] | undefined) ?? [])])];
      }
      steps++;
      rest = rest.slice(open + arg.length);
    }
    if (steps > 0) {
      out.set(m[1] as string, { type: 'object', properties: props, ...(required.length ? { required } : {}), additionalProperties: true });
    }
  }
  return out;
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
    const zodSchemas = extractZodObjectSchemas(src);
    // Guards for every route below them, and lists of guards kept under a name (`const superAdminOnly = [...]`).
    const shared = [...src.matchAll(/\brouter\.use\((.*)/g)];
    const named = [...src.matchAll(/\bconst (\w+) = (\[?require\w*Permission\(.*)/g)];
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
      const upload = /\breq\.files?\b/.test(own);
      const creates = /\bstatus\(201\)|\bsendOk\([^;]*, 201\)/.test(own);
      const answersOk = !creates || /\bstatus\(200\)/.test(own);
      // Status codes the handler actually sends (QA5): a generated client must
      // see 202/204/409/412/422/429 where they occur, not only 200/201.
      const sentCodes = new Set([
        ...[...own.matchAll(/\bstatus\((\d{3})\)/g)].map((x) => x[1] as string),
        // Tuple error tables (`[403, 'COMMENTS_CLOSED', ...]`) send their code too.
        ...[...own.matchAll(/\[\s*(\d{3})\s*,\s*'/g)].map((x) => x[1] as string),
      ]);
      const codeDescriptions: Record<string, string> = {
        '202': 'Accepted. Work is queued; body is `{ success: true, data, meta }`.',
        '204': 'No content.',
        '400': 'Bad request. Body is `{ success: false, error }`.',
        '401': 'Not signed in. Body is `{ success: false, error }`.',
        '403': 'Not allowed. Body is `{ success: false, error }`.',
        '404': 'Not found. Body is `{ success: false, error }`.',
        '409': 'Conflict. Body is `{ success: false, error }`.',
        '412': 'Precondition failed (stale If-Match). Body is `{ success: false, error }`.',
        '413': 'Payload too large. Body is `{ success: false, error }`.',
        '422': 'Validation failed, with `error.details`. Body is `{ success: false, error }`.',
        '429': 'Too many requests. Body is `{ success: false, error }`.',
      };
      const extraResponses: Record<string, { description: string }> = {};
      for (const code of [...sentCodes].sort()) {
        if (codeDescriptions[code]) extraResponses[code] = { description: codeDescriptions[code] };
      }
      const query = block.match(/(\w+Schema)\.(?:safeParse|parse)\(\s*req\.query/);
      // A limiter in the handler chain (named `*Limiter`, a factory call, or a
      // shared router.use limiter) means the operation can answer 429. Limiter
      // definitions sitting between routes are not use, so strip them first.
      const rateLimited = /\b\w*[Ll]imiters?\b/.test(block.replace(/const \w+ = create\w*Limiters?\([\s\S]*?\);\n/g, ''));
      const op: Record<string, unknown> = {
        operationId: `${method}_${path.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '')}`,
        tags: [tag],
        parameters: [...paramsOf(path)],
        responses: {
          ...(answersOk ? { '200': { description: 'Success. Body is `{ success: true, data, meta }`.' } } : {}),
          ...(creates ? { '201': { description: 'Created. Body is `{ success: true, data, meta }`.' } } : {}),
          ...extraResponses,
          ...(rateLimited ? { '429': { $ref: '#/components/responses/TooManyRequests' } } : {}),
          default: { description: 'Error. Body is `{ success: false, error: { code, message } }`.' },
        },
      };
      const summary = summaryAbove(src, m.index as number);
      if (summary) op.summary = summary;
      if (needsAuth) op.security = [{ sessionCookie: [] }, { appPassword: [] }, { apiToken: [] }];
      else if (/optionalAuth\(/.test(block)) op.security = [{}, { sessionCookie: [] }, { appPassword: [] }, { apiToken: [] }];
      if (perm.length) op['x-permissions'] = [...new Set(perm)];
      if (upload) {
        const many = /\breq\.files\b/.test(own);
        op.requestBody = { content: { 'multipart/form-data': { schema: { type: 'object', properties: { file: { type: 'string', format: 'binary' }, ...(many ? { files: { type: 'array', items: { type: 'string', format: 'binary' } } } : {}) } } } } };
      } else if (body || method === 'put' || method === 'patch' || (method !== 'get' && /\breq\.body\b/.test(own))) {
        op.requestBody = { content: { 'application/json': { schema: (body && zodSchemas.get(body[1] as string)) || { type: 'object' } } } };
      }
      if (body) op['x-request-schema'] = body[1];
      if (query) op['x-query-schema'] = query[1];
      {
        // Query fields: from the zod query schema when there is one, plus the
        // `req.query.<name>` reads the handler itself makes (most list routes
        // parse paging/filtering by hand). Names only where no schema speaks.
        const params = op.parameters as Array<Record<string, unknown>>;
        const seen = new Set(params.map((p) => p.name as string));
        const qs = query ? zodSchemas.get(query[1] as string) : undefined;
        if (qs) {
          const qRequired = new Set((qs.required as string[] | undefined) ?? []);
          for (const [name, schema] of Object.entries(qs.properties as Record<string, JsonSchema>)) {
            if (!seen.has(name)) params.push({ name, in: 'query', required: qRequired.has(name), schema });
            seen.add(name);
          }
        }
        for (const m of own.matchAll(/\breq\.query\.(\w+)|\breq\.query\[['"]([\w-]+)['"]\]/g)) {
          const name = (m[1] ?? m[2]) as string;
          if (seen.has(name)) continue;
          seen.add(name);
          params.push({
            name,
            in: 'query',
            required: false,
            schema: /^(page|limit|perPage|offset)$/.test(name) ? { type: 'integer', minimum: 1 } : { type: 'string' },
          });
        }
      }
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
      schemas: {
        Envelope: {
          type: 'object',
          required: ['success', 'data', 'meta'],
          properties: {
            success: { const: true },
            data: { description: 'The operation result; shape depends on the operation.' },
            meta: { $ref: '#/components/schemas/Meta' },
          },
        },
        ErrorEnvelope: {
          type: 'object',
          required: ['success', 'error', 'meta'],
          properties: {
            success: { const: false },
            error: {
              type: 'object',
              required: ['code', 'message'],
              properties: {
                code: { type: 'string', description: 'Stable machine-readable error code.' },
                message: { type: 'string' },
                httpStatus: { type: 'integer' },
                details: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: { path: { type: 'string' }, code: { type: 'string' }, message: { type: 'string' } },
                  },
                },
              },
              additionalProperties: true,
            },
            meta: { $ref: '#/components/schemas/Meta' },
          },
        },
        Meta: {
          type: 'object',
          required: ['timestamp', 'version'],
          properties: {
            timestamp: { type: 'string', format: 'date-time' },
            version: { type: 'string' },
            pagination: { $ref: '#/components/schemas/Pagination' },
          },
          additionalProperties: true,
        },
        Pagination: {
          type: 'object',
          properties: {
            page: { type: 'integer', minimum: 1 },
            limit: { type: 'integer', minimum: 1 },
            total: { type: 'integer', minimum: 0 },
            totalPages: { type: 'integer', minimum: 0 },
            nextCursor: { type: ['string', 'null'] },
          },
          additionalProperties: true,
        },
      },
      responses: {
        TooManyRequests: {
          description:
            'Rate limited. Body is `{ success: false, error: { code: "RATE_LIMITED", message } }`; wait `Retry-After` seconds. Counted answers also carry `RateLimit-Limit`, `RateLimit-Remaining` and `RateLimit-Reset` (seconds).',
          headers: {
            'Retry-After': { description: 'Seconds to wait before retrying.', schema: { type: 'integer' } },
            'RateLimit-Limit': { description: 'Requests allowed in the window.', schema: { type: 'integer' } },
            'RateLimit-Remaining': { description: 'Requests left in the window.', schema: { type: 'integer' } },
            'RateLimit-Reset': { description: 'Seconds until the window resets.', schema: { type: 'integer' } },
          },
          content: { 'application/json': { schema: { type: 'object' } } },
        },
      },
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
