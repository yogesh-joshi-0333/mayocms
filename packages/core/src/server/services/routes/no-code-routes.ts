/**
 * @module services/routes/no-code-routes.ts
 * @description F13 no-code routes: routes an admin defines in Admin → Routes (path + action + view + rules),
 * stored as JSON in `mayo_routes` (created on first use, like `mayo_models`), validated at save time
 * (reserved paths, duplicates, developer routes from routes.ts, models, views, roles, headers, CORS)
 * and compiled into one Express router that is rebuilt after every save (no restart).
 * With MAYO_SHARED_STATE=db a version counter tells the other servers to rebuild too.
 */

import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { Router, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { z } from 'zod';
import { DatabaseConnection, getDatabase } from '../../db/client.js';

import { getSiteDir } from '../../config/paths.js';
import { optionalAuth } from '../../middleware/auth.js';
import { createRateLimiter } from '../../middleware/rate-limit.js';
import { getDefaultSettings, getPost, renderContent } from '../../theme-api.js';
import { isPictureUrl } from '../../../shared/picture-url.js';
import { formatSiteDate, formatSiteDateTime, siteInputToIso, type SiteDateSettings } from '../../../shared/site-date.js';
import { renderView } from '../../site-app.js';
import { getDeveloperRoutePatterns, patternsOverlap, routeShapeKey } from './developer-patterns.js';
import { listPluginPages } from '../plugins/plugin-pages.js';
import { setNoCodeGetPaths } from './no-code-shapes.js';
import { sendThemed } from './themed-page.js';

export { patternsOverlap };
import { createLogger } from '../../logger.js';
import { isSystemInstalled } from '../installer/health-check.js';
import { getDbSharedState } from '../shared/shared-state.js';
import { isReservedPath, RedirectError, validateRedirectTarget } from '../content/redirect-service.js';
import { sanitizePluginHtml } from '../content/html-sanitizer.js';
import { getRouteAction } from '../plugins/route-actions.js';
import { escapeHtml, sanitizeHref } from '../content/tiptap-html.js';
import { SchemaError } from '../schema/schema-service.js';
import {
  canAccessModel,
  createRecord,
  deleteRecord,
  getModel,
  getRecord,
  listModels,
  listRecords,
  publishedOnlyFor,
  RESERVED_QUERY,
  sqlFor,
  updateRecord,
  withDependentComputed,
  type ModelActor,
  type ModelDefinition,
  type ModelRecord,
} from '../schema/model-service.js';
import { API_VERSION } from '../../http/api-version.js';

const logger = createLogger();

export const ROUTE_ACTIONS = ['show', 'list', 'page', 'redirect', 'create', 'json', 'update', 'delete', 'plugin'] as const;
export type RouteAction = (typeof ROUTE_ACTIONS)[number];

const SEGMENT = /^(?:[a-z0-9._~-]+|:[A-Za-z_][A-Za-z0-9_]*)$/;
const VIEW_NAME = /^[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)*$/;
const HEADER_NAME = /^[A-Za-z0-9-]{1,64}$/;
/** Headers a route may not set: security headers from helmet/CORS, and ones Mayo or HTTP itself manages. */
const BLOCKED_HEADERS = new Set([
  'content-security-policy',
  'content-security-policy-report-only',
  'strict-transport-security',
  'x-frame-options',
  'x-content-type-options',
  'x-xss-protection',
  'x-dns-prefetch-control',
  'x-download-options',
  'x-permitted-cross-domain-policies',
  'referrer-policy',
  'permissions-policy',
  'origin-agent-cluster',
  'set-cookie',
  'cache-control',
  'content-type',
  'content-length',
  'content-encoding',
  'location',
  'transfer-encoding',
  'connection',
  'vary',
  'host',
  'refresh',
  'clear-site-data',
]);
const BLOCKED_HEADER_PREFIXES = ['access-control-', 'cross-origin-', 'sec-', 'proxy-'];

export const RouteInputSchema = z
  .object({
    method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']),
    path: z.string().trim().min(2).max(200),
    action: z.enum(ROUTE_ACTIONS),
    model: z.string().max(64).optional(),
    /** Page slug (page), target URL (redirect), where to go after a form post (create), or `<plugin>/<action>` (plugin). */
    target: z.string().trim().max(1000).optional(),
    status: z.union([z.literal(301), z.literal(302)]).optional(),
    /** `views/<view>.html` in the site folder; empty = generated from the model's fields. */
    view: z.string().max(100).optional(),
    title: z.string().max(200).optional(),
    pageSize: z.number().int().min(1).max(100).optional(),
    sort: z.string().max(70).optional(),
    /** create/update: fields a visitor may send (empty = all). */
    fields: z.array(z.string().max(64)).max(100).optional(),
    rules: z
      .object({
        login: z.boolean().default(false),
        /** Send visitors who are not signed in to /login instead of answering 401. */
        loginRedirect: z.boolean().default(false),
        roles: z.array(z.string().max(64)).max(20).default([]),
        /** Fields shown only to members (signed-in users). */
        memberFields: z.array(z.string().max(64)).max(100).default([]),
        /** Requests per minute per IP; 0 = off. */
        rateLimit: z.number().int().min(0).max(10_000).default(0),
        /** Seconds a browser or CDN may cache the response (only for responses that do not depend on the user). */
        cacheTtl: z.number().int().min(0).max(31_536_000).default(0),
        /** Origins allowed to read a JSON route cross-site (no "*"). */
        cors: z.array(z.string().max(200)).max(20).default([]),
        headers: z.array(z.object({ name: z.string().max(64), value: z.string().max(500) }).strict()).max(20).default([]),
        /** Checked in order before everything else; the first match redirects. */
        redirectIf: z
          .array(
            z
              .object({
                when: z.enum(['signedIn', 'signedOut', 'role', 'query']),
                roles: z.array(z.string().max(64)).max(20).optional(),
                param: z.string().max(64).optional(),
                value: z.string().max(200).optional(),
                to: z.string().trim().min(1).max(1000),
                status: z.union([z.literal(301), z.literal(302)]).optional(),
              })
              .strict()
          )
          .max(10)
          .default([]),
      })
      .strict()
      .default({ login: false, loginRedirect: false, roles: [], memberFields: [], rateLimit: 0, cacheTtl: 0, cors: [], headers: [], redirectIf: [] }),
  })
  .strict();

export type RouteInput = z.input<typeof RouteInputSchema>;
export type NoCodeRoute = z.output<typeof RouteInputSchema> & { id: string; createdAt: string; updatedAt: string };

// ---------------------------------------------------------------------------------------------
// Storage

const ready = new WeakSet<DatabaseConnection>();
async function table(conn: DatabaseConnection) {
  const sql = sqlFor(conn);
  if (!ready.has(conn)) {
    // VARCHAR key: MySQL cannot use TEXT as a primary key.
    await sql.run('CREATE TABLE IF NOT EXISTS mayo_routes (id VARCHAR(255) PRIMARY KEY, definition TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)');
    ready.add(conn);
  }
  return sql;
}

/** Creates `mayo_routes` when missing (db:switch prepares the target with it). */
export const ensureRoutesTable = table;

export async function listNoCodeRoutes(conn: DatabaseConnection): Promise<NoCodeRoute[]> {
  const rows = await (await table(conn)).all('SELECT id, definition, created_at, updated_at FROM mayo_routes ORDER BY created_at, id');
  const routes = rows.map((r) => ({
    ...(JSON.parse(String(r.definition)) as z.output<typeof RouteInputSchema>),
    id: String(r.id),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  }));
  // Keep the leaf registry plugin pages check at claim time in step with the saved routes.
  setNoCodeGetPaths(routes.filter((r) => methodsOf(r).includes('GET')).map((r) => r.path));
  return routes;
}

const fail = (message: string, code = 'VALIDATION_ERROR', status = 400): never => {
  throw new SchemaError(code, message, status);
};

const segments = (path: string) => path.split('/').slice(1);
const params = (path: string) => segments(path).filter((s) => s.startsWith(':')).map((s) => s.slice(1));
/** `/products/:slug` and `/products/:id` are the same route. */
const shapeKey = routeShapeKey;
/** create also answers GET with its form; update answers PUT and PATCH; plugin uses its own method. */
export const methodsOf = (r: Pick<NoCodeRoute, 'action' | 'method'>): string[] =>
  r.action === 'create' ? ['GET', 'POST'] : r.action === 'update' ? ['PUT', 'PATCH'] : r.action === 'plugin' ? [r.method] : [r.action === 'delete' ? 'DELETE' : 'GET'];
const WRITES = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
/** Actions that always answer in JSON. */
const JSON_ACTIONS = new Set(['json', 'update', 'delete']);

export function listViews(siteDir: string = getSiteDir()): string[] {
  const dir = resolve(siteDir, 'views');
  if (!existsSync(dir)) return [];
  return (readdirSync(dir, { recursive: true }) as string[])
    .filter((f) => f.endsWith('.html'))
    .map((f) => f.slice(0, -'.html'.length).split(sep).join('/'))
    .filter((v) => VIEW_NAME.test(v))
    .sort();
}

function checkHeader(name: string, value: string): void {
  const lower = name.toLowerCase();
  if (!HEADER_NAME.test(name)) fail(`Header name "${name}" may only use letters, numbers and "-".`);
  if (BLOCKED_HEADERS.has(lower) || BLOCKED_HEADER_PREFIXES.some((p) => lower.startsWith(p))) {
    fail(`Header "${name}" is managed by Mayo and cannot be set by a route.`);
  }
  if (/[\u0000-\u001f\u007f]/.test(value)) fail(`Header "${name}" value must not contain line breaks or control characters.`);
}

function checkOrigin(origin: string): void {
  let url: URL | null = null;
  try {
    url = new URL(origin);
  } catch {
    // reported below
  }
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.origin !== origin) {
    fail(`CORS origin "${origin}" must be a full origin like https://example.com (no "*", path or trailing slash).`);
  }
}

/** Validates a route against the database, the site folder and the saving user. Returns the normalised definition. */
async function validateRoute(conn: DatabaseConnection, input: unknown, actor: ModelActor, selfId?: string) {
  const parsed = RouteInputSchema.safeParse(input);
  if (!parsed.success) {
    throw new SchemaError(
      'VALIDATION_ERROR',
      parsed.error.issues[0]?.message ?? 'Invalid route.',
      400,
      parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }))
    );
  }
  const r = parsed.data;
  const segs = segments(r.path);
  if (!r.path.startsWith('/') || segs.length > 10 || segs.some((s) => !SEGMENT.test(s) || s === '.' || s === '..')) {
    fail('Path must look like /shop or /products/:slug: lowercase letters, numbers, "-", "_", "." and ":param" segments only.', 'INVALID_PATH');
  }
  if (new Set(params(r.path)).size !== params(r.path).length) fail('Each :param name may appear only once.', 'INVALID_PATH');
  if (isReservedPath(r.path)) fail(`Path '${r.path}' is reserved by Mayo (/api, /admin, /setup, /wp-json, /uploads, …).`, 'RESERVED_PATH');
  const allowedMethods: Record<string, string[]> = { create: ['POST'], update: ['PUT', 'PATCH'], delete: ['DELETE'], plugin: ['GET', 'POST'] };
  if (!(allowedMethods[r.action] ?? ['GET']).includes(r.method)) {
    fail(`This action uses ${(allowedMethods[r.action] ?? ['GET']).join(' or ')}.`);
  }
  if ((r.action === 'update' || r.action === 'delete') && !r.rules.login && r.rules.roles.length === 0) {
    fail('Update and delete routes must be limited to signed-in users or roles.');
  }

  let model: ModelDefinition | null = null;
  if (['show', 'list', 'create', 'json', 'update', 'delete'].includes(r.action)) {
    model = r.model ? await getModel(conn, r.model) : null;
    if (!model) fail('Choose an existing model.');
    // Publishing data through a route must not give away more than the saving admin can see or do.
    const need = r.action === 'create' || r.action === 'update' || r.action === 'delete' ? r.action : 'read';
    if (!canAccessModel(model!, actor, need)) fail(`You need model:${model!.slug}:${need} to publish this model.`, 'AUTH_FORBIDDEN', 403);
    // "Any signed-in visitor" may only change records on an owner-only model, where each person reaches just their own.
    // On a shared model it would let every member edit or delete every record, so the roles that may do it must be named.
    if ((r.action === 'update' || r.action === 'delete') && !model!.ownerOnly && r.rules.roles.length === 0) {
      fail(`${r.action === 'update' ? 'Update' : 'Delete'} routes on a shared model must list the roles that may use them (or turn on "owner only" for the model, so people reach only their own records).`);
    }
  } else if (r.model) {
    fail('Only model actions (show, list, create, update, delete, JSON) use a model.');
  }
  const names = new Set(model?.fields.map((f) => f.name) ?? []);
  for (const f of [...r.rules.memberFields, ...(r.fields ?? [])]) if (!names.has(f)) fail(`Unknown field "${f}".`);
  for (const f of r.fields ?? []) if (model?.fields.find((x) => x.name === f)?.type === 'computed') fail(`"${f}" is a computed field and cannot be set.`);

  if (r.action === 'show' && params(r.path).length === 0) fail('A "show one record" route needs a :param in its path, e.g. /products/:slug.');
  if (r.action === 'create' && params(r.path).length > 0) fail('A form route cannot have :params in its path.');
  if ((r.action === 'update' || r.action === 'delete') && params(r.path).length === 0) fail('Update and delete routes need a :param for the record, e.g. /api-like/products/:id.');
  if (r.action === 'plugin' && !getRouteAction(r.target ?? '')) fail('Choose an action from an active plugin with the approved routes:action permission.');
  for (const c of r.rules.redirectIf) {
    if (c.when === 'role' && !c.roles?.length) fail('A "role" condition needs at least one role.');
    if (c.when === 'query' && (!c.param || !/^[A-Za-z0-9_.-]{1,64}$/.test(c.param) || c.value === undefined)) fail('A "query" condition needs a parameter name (letters, digits, ".", "-", "_") and a value.');
    try {
      c.to = validateRedirectTarget(c.to);
    } catch (err) {
      if (err instanceof RedirectError) fail(err.message);
      throw err;
    }
  }
  if (r.action === 'page' && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(r.target ?? '')) fail('Enter the slug of an existing page or post, e.g. about.');
  if (r.action === 'redirect' && !r.target) fail('Enter where to redirect to.');
  if ((r.action === 'redirect' || r.action === 'create') && r.target) {
    try {
      r.target = validateRedirectTarget(r.target);
    } catch (err) {
      if (err instanceof RedirectError) fail(err.message);
      throw err;
    }
  }
  if (r.sort) {
    const name = r.sort.replace(/^-/, '');
    const f = model?.fields.find((x) => x.name === name);
    if (f ? ['manyToMany', 'json', 'richtext', 'computed'].includes(f.type) : !['id', 'created_at', 'updated_at', ...(model?.publishable ? ['status'] : []), ...(model?.ownerOnly ? ['owner_id'] : [])].includes(name)) fail(`Cannot sort by "${name}".`);
  }
  if (r.view) {
    if (!VIEW_NAME.test(r.view) || !listViews().includes(r.view)) fail(`View views/${r.view}.html not found in the site folder.`);
  }
  if (r.rules.cors.length > 0 && r.action !== 'json') fail('CORS applies to JSON routes only.');
  for (const o of r.rules.cors) checkOrigin(o);
  for (const h of r.rules.headers) checkHeader(h.name, h.value);
  const allRoles = [...r.rules.roles, ...r.rules.redirectIf.flatMap((c) => c.roles ?? [])];
  if (allRoles.length > 0) {
    const known = new Set((await sqlFor(conn).all('SELECT id FROM roles')).map((row) => String(row.id)));
    for (const role of allRoles) if (!known.has(role)) fail(`Unknown role "${role}".`);
  }

  // Conflicts: another saved route with the same method and path shape, or a developer route that would win.
  for (const other of await listNoCodeRoutes(conn)) {
    if (other.id === selfId) continue;
    if (shapeKey(other.path) === shapeKey(r.path) && methodsOf(other).some((m) => methodsOf(r).includes(m))) {
      fail(`Another route already answers ${r.method} ${other.path}.`, 'ROUTE_CONFLICT', 409);
    }
  }
  for (const dev of getDeveloperRoutePatterns()) {
    if (methodsOf(r).includes(dev.method) && patternsOverlap(dev.path, r.path)) {
      fail(`The developer route ${dev.method} ${dev.path} (routes.ts) already answers this path.`, 'ROUTE_CONFLICT', 409);
    }
  }
  // No-code routes run before plugin pages, so the same shape would shadow the plugin's page.
  if (methodsOf(r).includes('GET')) {
    const page = listPluginPages().find((p) => shapeKey(p.path) === shapeKey(r.path));
    if (page) fail(`The plugin "${page.plugin}" already answers GET ${page.path}; pick another path or switch that plugin off.`, 'ROUTE_CONFLICT', 409);
  }
  return r;
}

export async function createNoCodeRoute(conn: DatabaseConnection, input: unknown, actor: ModelActor): Promise<NoCodeRoute> {
  const def = await validateRoute(conn, input, actor);
  const id = randomUUID();
  const now = new Date().toISOString();
  await (await table(conn)).run('INSERT INTO mayo_routes (id, definition, created_at, updated_at) VALUES (?, ?, ?, ?)', [id, JSON.stringify(def), now, now]);
  return { ...def, id, createdAt: now, updatedAt: now };
}

export async function updateNoCodeRoute(conn: DatabaseConnection, id: string, input: unknown, actor: ModelActor): Promise<NoCodeRoute> {
  const existing = (await listNoCodeRoutes(conn)).find((r) => r.id === id);
  if (!existing) fail('Route not found.', 'ROUTE_NOT_FOUND', 404);
  const def = await validateRoute(conn, input, actor, id);
  const now = new Date().toISOString();
  await (await table(conn)).run('UPDATE mayo_routes SET definition = ?, updated_at = ? WHERE id = ?', [JSON.stringify(def), now, id]);
  return { ...def, id, createdAt: existing!.createdAt, updatedAt: now };
}

export async function deleteNoCodeRoute(conn: DatabaseConnection, id: string): Promise<boolean> {
  const sql = await table(conn);
  if ((await sql.all('SELECT id FROM mayo_routes WHERE id = ?', [id])).length === 0) return false;
  await sql.run('DELETE FROM mayo_routes WHERE id = ?', [id]);
  return true;
}

// ---------------------------------------------------------------------------------------------
// Generated templates and rendering

/** Escapes text that goes into a template, including `{` so labels cannot become tokens. */
const lit = (text: string) => escapeHtml(text).replace(/[{}]/g, (c) => (c === '{' ? '&#123;' : '&#125;'));
const titleField = (m: ModelDefinition) => m.fields.find((f) => f.type === 'text' || f.type === 'slug')?.name ?? 'id';

/** Field types a visitor sees as a picture, a link or a table: `{{photo}}` is the address, `{{{photo_html}}}` the picture. */
const SHOWN_AS_HTML = new Set(['media', 'url', 'email', 'repeater']);

/** The tokens that may print raw HTML: richtext fields and the `_html` of pictures and links (never a field with that name). */
function rawTokens(model: ModelDefinition): (key: string) => boolean {
  const names = new Set(model.fields.map((f) => f.name));
  const raw = new Set(model.fields.flatMap((f) => (f.type === 'richtext' ? [f.name] : SHOWN_AS_HTML.has(f.type) && !names.has(`${f.name}_html`) ? [`${f.name}_html`] : [])));
  return (key) => raw.has(key);
}

/** A picture, file, web address or e-mail address as HTML. */
function valueHtml(type: string, value: string, about: string): string {
  if (!value) return '';
  const href = type === 'email' ? `mailto:${value}` : sanitizeHref(value);
  if (href === '#') return escapeHtml(value);
  if (type === 'media' && isPictureUrl(value)) return `<img src="${escapeHtml(href)}" alt="${escapeHtml(about)}" loading="lazy">`;
  return `<a href="${escapeHtml(href)}" rel="noopener noreferrer">${escapeHtml(type === 'media' ? value.split('/').pop()! : value)}</a>`;
}

/** Repeating rows as a small table. */
function rowsHtml(columns: NonNullable<ModelDefinition['fields'][number]['subFields']>, rows: Array<Record<string, unknown>>): string {
  if (rows.length === 0) return '';
  const cell = (v: unknown) => escapeHtml(typeof v === 'boolean' ? (v ? 'Yes' : 'No') : String(v ?? ''));
  const head = columns.map((c) => `<th scope="col">${escapeHtml(c.label)}</th>`).join('');
  return `<table><thead><tr>${head}</tr></thead><tbody>${rows.map((row) => `<tr>${columns.map((c) => `<td>${cell(row[c.name])}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}

/** The template used when a route has no view: `{{field}}` tokens (escaped), `{{{field}}}` only for richtext, pictures and links. */
export function defaultTemplate(action: RouteAction, model: ModelDefinition | null): string {
  if (action === 'page') return '<article>\n  <h1>{{title}}</h1>\n  {{{html}}}\n</article>\n';
  if (!model) return '';
  const title = titleField(model);
  const raw = rawTokens(model);
  const rows = (skipRich: boolean) =>
    model.fields
      .filter((f) => f.name !== title && f.type !== 'slug' && !(skipRich && f.type === 'richtext'))
      .map((f) => {
        const html = f.type === 'richtext' ? f.name : SHOWN_AS_HTML.has(f.type) ? `${f.name}_html` : '';
        return `    <dt>${lit(f.label)}</dt><dd>${html && raw(html) ? `{{{${html}}}}` : `{{${f.name}}}`}</dd>`;
      })
      .join('\n');
  if (action === 'list') {
    return `<article class="mayo-item">\n  <h2><a href="{{_url}}">{{${title}}}</a></h2>\n  <dl>\n${rows(true)}\n  </dl>\n</article>\n`;
  }
  if (action === 'create') return '{{{form}}}\n';
  return `<article class="mayo-record">\n  <h1>{{${title}}}</h1>\n  <dl>\n${rows(false)}\n  </dl>\n</article>\n`;
}

/** A field without a value takes no line; pictures fit; formatted text keeps its paragraphs and lists in any theme. */
const valueCss = (scope: string) =>
  [
    ':is(dt:has(+ dd:empty),dd:empty){display:none}',
    'dd img{display:block;max-width:min(100%,24rem);height:auto;border-radius:6px}',
    'dd :is(p,ul,ol,blockquote){margin:0 0 .75rem}',
    'dd :is(ul,ol){padding-left:1.25rem}',
    'dd li p{margin:0}',
    'dd>:last-child{margin-bottom:0}',
    'dd :is(th,td){padding:.15rem 1rem .15rem 0;text-align:left}',
  ]
    .map((rule) => `${scope} ${rule}`)
    .join('');

/** Only for what routed pages print themselves; the theme styles the rest. */
const ROUTED_CSS =
  `.mayo-routed a{color:var(--accentText,inherit)}.mayo-routed dl{display:grid;grid-template-columns:max-content minmax(0,1fr);gap:.25rem 1rem;margin:.5rem 0}.mayo-routed dt{font-weight:600}.mayo-routed dd{margin:0;overflow-wrap:anywhere}${valueCss('.mayo-routed')}.mayo-routed .mayo-item{border-bottom:1px solid #e2e8f0;padding:1rem 0}.mayo-routed .mayo-item h2{margin:0 0 .5rem}.mayo-routed form label{display:block;margin-top:.75rem;font-weight:600}.mayo-routed form :is(input:not([type="checkbox"]),textarea,select){box-sizing:border-box;width:100%;padding:.6rem .75rem;font:inherit;border:1px solid #64748b;border-radius:6px}.mayo-routed form button{margin-top:1.25rem;padding:.6rem 1.25rem;font:inherit;font-weight:600;cursor:pointer;border:0;border-radius:6px;background:var(--mayo-accent,var(--accent,#2563eb));color:var(--mayo-on-accent,var(--on-accent,#fff))}.mayo-routed fieldset{margin:.75rem 0 0;padding:0;border:0}.mayo-routed legend{font-weight:600}.mayo-routed form fieldset label{margin-top:.25rem;font-weight:400}.mayo-routed .mayo-note{padding:.75rem;background:#f4f4f5;color:#18181b;border-radius:.5rem}`;

/** The page inside the active theme. The theme prints the title, so a first heading with the same text is left out. */
function sendPage(req: Request, res: Response, next: NextFunction, title: string, body: string, status = 200): void {
  const own = body.replace(/<h1\b[^>]*>([\s\S]*?)<\/h1>\s*/, (all, text: string) => (text.trim() === escapeHtml(title) ? '' : all));
  sendThemed(req, res, next, { status, title, body: `<div class="mayo-routed"><style>${ROUTED_CSS}</style>${own}</div>`, plain: page(title, body) });
}

function page(title: string, body: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>body{font-family:system-ui,sans-serif;max-width:56rem;margin:2rem auto;padding:0 1rem;line-height:1.5}dl{display:grid;grid-template-columns:max-content 1fr;gap:.25rem 1rem}dt{font-weight:600}dd{margin:0}${valueCss('main')}.mayo-item{border-bottom:1px solid #ddd;padding:1rem 0}form label{display:block;margin-top:.75rem;font-weight:600}form input,form textarea,form select{width:100%;padding:.4rem}form button{margin-top:1.25rem}.mayo-note{padding:.75rem;background:#f4f4f5;border-radius:.5rem}</style>
</head>
<body>
<main>
${body}
</main>
</body>
</html>`;
}

function readView(view: string): string {
  const file = join(resolve(getSiteDir(), 'views'), ...view.split('/')) + '.html';
  if (!existsSync(file)) throw new Error(`View not found: views/${view}.html`);
  return readFileSync(file, 'utf8');
}

/**
 * Record values ready for `{{tokens}}`: members-only fields emptied for visitors, richtext sanitised, dates in the
 * site's time zone and format (`{{<field>_iso}}` has the stored UTC time, for `<time datetime>`).
 */
function viewData(model: ModelDefinition, rec: ModelRecord, hidden: Set<string>, site: SiteDateSettings): Record<string, unknown> {
  const out: Record<string, unknown> = { id: rec.id };
  const date = (name: string, v: unknown) => {
    out[name] = formatSiteDateTime(v as string | null, site);
    out[`${name}_iso`] = v ?? '';
  };
  date('created_at', rec.created_at);
  date('updated_at', rec.updated_at);
  for (const f of model.fields) {
    const v = rec[f.name];
    if (hidden.has(f.name)) out[f.name] = '';
    else if (f.type === 'richtext') out[f.name] = sanitizePluginHtml(String(v ?? ''));
    else if (f.type === 'datetime') date(f.name, v);
    else if (f.type === 'boolean') out[f.name] = v === null ? '' : v ? 'Yes' : 'No';
    else if (f.type === 'repeater') {
      const rows = (Array.isArray(v) ? v : []) as Array<Record<string, unknown>>;
      out[f.name] = rows.map((row) => (f.subFields ?? []).map((c) => String(row[c.name] ?? '')).filter(Boolean).join(' ')).join(', ');
      out[`${f.name}_html`] ??= rowsHtml(f.subFields ?? [], rows);
    } else if (Array.isArray(v)) out[f.name] = v.join(', ');
    else out[f.name] = v;
    if (SHOWN_AS_HTML.has(f.type)) out[`${f.name}_html`] ??= valueHtml(f.type, String(out[f.name] ?? ''), String(rec[titleField(model)] ?? ''));
  }
  return out;
}

function jsonRecord(rec: ModelRecord, hidden: Set<string>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(rec).filter(([k]) => !hidden.has(k) && k !== '_related'));
}

const meta = () => ({ timestamp: new Date().toISOString(), version: API_VERSION });
const jsonError = (res: Response, status: number, code: string, message: string, details?: unknown) =>
  void res.status(status).json({ success: false, error: { code, message, httpStatus: status, ...(details ? { details } : {}) }, meta: meta() });

function membersNote(req: Request): string {
  return `<p class="mayo-note">Some details are for members only. <a href="/login?next=${escapeHtml(encodeURIComponent(req.originalUrl))}">Sign in</a> to see them.</p>`;
}

/** Strict same-origin check for public form posts: Origin (or Referer) must be this host, with or without a session. */
function sameOriginOnly(req: Request, res: Response, next: NextFunction): void {
  const site = req.get('sec-fetch-site');
  const source = req.get('origin') ?? req.get('referer');
  let host: string | null = null;
  try {
    host = source && source !== 'null' ? new URL(source).host : null;
  } catch {
    host = null;
  }
  if ((site && site !== 'same-origin') || !host || host !== req.get('host')) {
    jsonError(res, 403, 'CSRF_ORIGIN_MISMATCH', 'Form posts must come from this site.');
    return;
  }
  next();
}

/** Text typed in a plain box as HTML: an empty line starts a paragraph, a line end is a break. Text that is HTML already stays. */
function typedTextToHtml(text: string): string {
  if (/<\/?(?:a|blockquote|br|em|h[1-6]|li|ol|p|strong|ul)(?:\s[^<>]*)?\/?>/i.test(text)) return text;
  const paragraphs = text.replace(/\r\n?/g, '\n').split(/\n[ \t]*\n/).map((part) => part.trim()).filter(Boolean);
  return paragraphs.map((part) => `<p>${escapeHtml(part).replace(/\n/g, '<br />')}</p>`).join('');
}

/** Form fields arrive as strings; turn them into the types the model's zod schema expects. */
function coerceForm(model: ModelDefinition, body: Record<string, unknown>, allowed: string[] | undefined, timezone: string | null | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = { ...body };
  for (const f of model.fields) {
    const v = out[f.name];
    if (f.type === 'boolean') {
      // An unticked checkbox sends nothing.
      if (v !== undefined) out[f.name] = ['on', 'true', '1'].includes(String(v));
      else if (!allowed?.length || allowed.includes(f.name)) out[f.name] = false;
    } else if (typeof v === 'string' && f.type === 'number' && v !== '') out[f.name] = Number(v);
    else if (typeof v === 'string' && (f.type === 'manyToMany' || f.type === 'multiselect')) out[f.name] = v === '' ? [] : [v];
    else if (typeof v === 'string' && f.type === 'richtext') out[f.name] = typedTextToHtml(v);
    // The visitor means the site's time, wherever the server runs. A full date with its own zone stays as it is.
    else if (typeof v === 'string' && f.type === 'datetime' && /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d)?$/.test(v)) out[f.name] = siteInputToIso(v, timezone) ?? v;
  }
  return out;
}

/** Fields a visitor cannot fill in on a generated form: they need the media library, other records or rows. */
const NOT_IN_FORMS = new Set(['manyToMany', 'belongsTo', 'media', 'repeater', 'computed']);

function formHtml(route: NoCodeRoute, model: ModelDefinition, values: Record<string, unknown>, errors: Array<{ path: string; message: string }>): string {
  const allowed = route.fields?.length ? new Set(route.fields) : null;
  const inputs = model.fields
    .filter((f) => (!allowed || allowed.has(f.name)) && !NOT_IN_FORMS.has(f.type))
    .map((f) => {
      const id = `f-${f.name}`;
      const req = f.required ? ' required' : '';
      const val = values[f.name] === undefined || values[f.name] === null ? '' : escapeHtml(String(values[f.name]));
      const star = f.required ? '<span aria-hidden="true"> *</span>' : '';
      const label = `<label for="${id}">${escapeHtml(f.label)}${star}</label>`;
      if (f.type === 'boolean') return `<label for="${id}"><input type="checkbox" id="${id}" name="${f.name}" value="on"${val === 'on' || val === 'true' ? ' checked' : ''}> ${escapeHtml(f.label)}</label>`;
      if (f.type === 'richtext' || f.type === 'json') return `${label}<textarea id="${id}" name="${f.name}" rows="5"${req}>${val}</textarea>`;
      if (f.type === 'select') {
        const opts = (f.options ?? []).map((o) => `<option value="${escapeHtml(o)}"${o === values[f.name] ? ' selected' : ''}>${escapeHtml(f.optionLabels?.[o] ?? o)}</option>`).join('');
        return `${label}<select id="${id}" name="${f.name}"${req}><option value=""></option>${opts}</select>`;
      }
      if (f.type === 'multiselect') {
        const picked = [values[f.name]].flat().map(String);
        const boxes = (f.options ?? []).map((o) => `<label><input type="checkbox" name="${f.name}" value="${escapeHtml(o)}"${picked.includes(o) ? ' checked' : ''}> ${escapeHtml(f.optionLabels?.[o] ?? o)}</label>`).join('');
        return `<fieldset><legend>${escapeHtml(f.label)}${star}</legend>${boxes}</fieldset>`;
      }
      const type = ({ number: 'number', date: 'date', decimal: 'text', email: 'email', url: 'url', datetime: 'datetime-local' } as Record<string, string>)[f.type] ?? 'text';
      return `${label}<input type="${type}" id="${id}" name="${f.name}" value="${val}"${type === 'number' ? ' step="any"' : ''}${req}>`;
    })
    .join('\n');
  const labelOf = (path: string) => model.fields.find((f) => f.name === path.split('.')[0])?.label ?? path;
  const errorList = errors.length
    ? `<div role="alert"><p>Please fix:</p><ul>${errors.map((e) => `<li>${escapeHtml(e.path ? `${labelOf(e.path)}: ${e.message}` : e.message)}</li>`).join('')}</ul></div>`
    : '';
  return `${errorList}<form method="post" action="${escapeHtml(route.path)}">\n${inputs}\n<p><button type="submit">Send</button></p>\n</form>`;
}

// ---------------------------------------------------------------------------------------------
// Compiling routes into a router

/** Literal segments before params, so `/products/featured` wins over `/products/:slug`. */
function specificity(a: NoCodeRoute, b: NoCodeRoute): number {
  const sa = segments(a.path);
  const sb = segments(b.path);
  for (let i = 0; i < Math.min(sa.length, sb.length); i++) {
    const d = Number(sa[i]!.startsWith(':')) - Number(sb[i]!.startsWith(':'));
    if (d !== 0) return d;
  }
  return sb.length - sa.length;
}

function dependsOnUser(r: NoCodeRoute): boolean {
  return (
    r.rules.login ||
    r.rules.loginRedirect ||
    r.rules.roles.length > 0 ||
    r.rules.memberFields.length > 0 ||
    r.rules.redirectIf.some((c) => c.when !== 'query') ||
    ['page', 'create', 'update', 'delete', 'plugin'].includes(r.action)
  );
}

function rulesFor(r: NoCodeRoute): RequestHandler[] {
  const chain: RequestHandler[] = [];
  chain.push((req, res, next) => {
    for (const h of r.rules.headers) res.setHeader(h.name, h.value);
    // Never let a shared cache keep a response that depends on who asked.
    if (dependsOnUser(r) || req.userSession) res.setHeader('Cache-Control', 'private, no-store');
    else if (r.rules.cacheTtl > 0) res.setHeader('Cache-Control', `public, max-age=${r.rules.cacheTtl}`);
    const origin = req.get('origin');
    if (r.rules.cors.length > 0) {
      res.vary('Origin');
      // No Allow-Credentials (the global CORS middleware adds it): cross-site readers always get the anonymous view.
      res.removeHeader('Access-Control-Allow-Credentials');
      if (origin && r.rules.cors.includes(origin)) res.setHeader('Access-Control-Allow-Origin', origin);
      else res.removeHeader('Access-Control-Allow-Origin');
    }
    next();
  });
  if (r.rules.rateLimit > 0) chain.push(createRateLimiter({ name: `route:${r.id}`, max: r.rules.rateLimit, windowMs: 60_000 }));
  if (r.rules.redirectIf.length > 0) {
    chain.push((req, res, next) => {
      const user = req.userSession?.user ?? null;
      const hit = r.rules.redirectIf.find((c) =>
        c.when === 'signedIn'
          ? user !== null
          : c.when === 'signedOut'
            ? user === null
            : c.when === 'role'
              ? user !== null && (c.roles ?? []).includes(user.roleId)
              : req.query[c.param!] === c.value
      );
      if (hit) return res.redirect(hit.status ?? 302, hit.to);
      next();
    });
  }
  if (r.rules.login || r.rules.loginRedirect || r.rules.roles.length > 0) {
    const html = !JSON_ACTIONS.has(r.action);
    chain.push((req, res, next) => {
      const user = req.userSession?.user;
      if (!user) {
        if (r.rules.loginRedirect) return res.redirect(302, `/login?next=${encodeURIComponent(req.originalUrl)}`);
        if (html) return sendPage(req, res, next, 'Sign in', `<p class="mayo-note">Please <a href="/login?next=${escapeHtml(encodeURIComponent(req.originalUrl))}">sign in</a> to see this page.</p>`, 401);
        return jsonError(res, 401, 'AUTH_UNAUTHORIZED', 'Authentication required. Please sign in.');
      }
      if (r.rules.roles.length > 0 && user.roleId !== 'super-admin' && !r.rules.roles.includes(user.roleId)) {
        if (html) return sendPage(req, res, next, 'No access', '<p class="mayo-note">You do not have access to this page.</p>', 403);
        return jsonError(res, 403, 'AUTH_FORBIDDEN', 'Your role cannot open this route.');
      }
      next();
    });
  }
  return chain;
}

function listQuery(req: Request, r: NoCodeRoute, model: ModelDefinition, hidden: Set<string>) {
  const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
  const filters: Record<string, string> = {};
  const known = new Set([...model.fields.map((f) => f.name), 'id', 'created_at', 'updated_at', 'status', 'owner_id']);
  for (const [key, value] of Object.entries(req.query)) {
    if (RESERVED_QUERY.has(key) || typeof value !== 'string') continue;
    // Visitors arrive with other parameters too (?utm_source=…, ?fbclid=…): only an API reader is told about unknown ones.
    if (r.action === 'list' && !known.has(key.split('.')[0]!)) continue;
    filters[key] = value;
  }
  const sort = str(req.query.sort) ?? r.sort;
  // Filtering, sorting or searching on a hidden field would leak its value to visitors.
  const touchesHidden =
    Object.keys(filters).some((k) => hidden.has(k.split('.')[0]!)) ||
    (sort !== undefined && hidden.has(sort.replace(/^-/, ''))) ||
    (str(req.query.search) !== undefined && model.fields.some((f) => hidden.has(f.name) && ['text', 'richtext', 'slug', 'email', 'url', 'select'].includes(f.type)));
  if (touchesHidden) throw new SchemaError('VALIDATION_ERROR', 'Members-only fields cannot be used to filter, sort or search.', 400);
  const pageSize = r.pageSize ?? 20;
  return {
    page: Number.parseInt(str(req.query.page) ?? '1', 10),
    limit: Math.min(pageSize, Number.parseInt(str(req.query.limit) ?? String(pageSize), 10) || pageSize),
    search: str(req.query.search),
    sort,
    filters,
  };
}

function pagination(req: Request, page: number, totalPages: number): string {
  if (totalPages <= 1) return '';
  const link = (p: number, label: string) => {
    const q = new URLSearchParams(Object.entries(req.query).filter(([, v]) => typeof v === 'string') as Array<[string, string]>);
    q.set('page', String(p));
    return `<a href="${escapeHtml(`${req.path}?${q.toString()}`)}" rel="${label === 'Previous' ? 'prev' : 'next'}">${label}</a>`;
  };
  return `<nav aria-label="Pagination"><p>${page > 1 ? link(page - 1, 'Previous') : ''} Page ${page} of ${totalPages} ${page < totalPages ? link(page + 1, 'Next') : ''}</p></nav>`;
}

function actionFor(r: NoCodeRoute, all: NoCodeRoute[]): RequestHandler[] {
  const conn = () => getDatabase();
  const param = params(r.path).at(-1);
  // Detail links in generated list pages point at a show route for the same model, if there is one.
  const detail = all.find((x) => x.action === 'show' && x.model === r.model && params(x.path).length === 1);
  const handle = (fn: (req: Request, res: Response, next: NextFunction) => Promise<void>): RequestHandler => (req, res, next) => {
    fn(req, res, next).catch((err: unknown) => {
      if (err instanceof SchemaError && err.code === 'MODEL_NOT_FOUND') return next();
      if (err instanceof SchemaError && !res.headersSent) {
        if (JSON_ACTIONS.has(r.action) || req.is('application/json')) return jsonError(res, err.httpStatus, err.code, err.message, err.details);
        return sendPage(req, res, next, 'Error', `<p role="alert">${escapeHtml(err.message)}</p>`, err.httpStatus);
      }
      next(err);
    });
  };
  const loadModel = async () => (await getModel(conn(), r.model ?? '')) ?? fail('Model not found.', 'MODEL_NOT_FOUND', 404);
  // Computed fields that read a members-only field are hidden with it.
  const hiddenFor = (req: Request, model: ModelDefinition) => withDependentComputed(model, new Set(req.userSession ? [] : r.rules.memberFields));
  const publishedOnly = (req: Request, model: ModelDefinition) => publishedOnlyFor(model, req.userSession?.user);
  const send = (req: Request, res: Response, next: NextFunction, title: string, body: string, hidden: Set<string>) =>
    sendPage(req, res, next, title, `${hidden.size > 0 ? membersNote(req) : ''}${body}`);

  switch (r.action) {
    case 'redirect':
      return [(_req, res) => res.redirect(r.status ?? 302, r.target!)];
    case 'page':
      return [
        handle(async (req, res, next) => {
          const viewer = { isMember: Boolean(req.userSession), user: req.userSession?.user ?? null };
          const post = (await getPost('page', r.target!, viewer)) ?? (await getPost('post', r.target!, viewer));
          if (!post) return next();
          const data = { title: post.title, excerpt: post.excerpt ?? '', html: renderContent(post), slug: post.slug, published_at: formatSiteDate(post.publishedAt, await getDefaultSettings()), published_at_iso: post.publishedAt ?? '' };
          const body = renderView(r.view ? readView(r.view) : defaultTemplate('page', null), data, (k) => k === 'html');
          send(req, res, next, r.title || post.title, `${post.locked ? membersNote(req) : ''}${body}`, new Set());
        }),
      ];
    case 'show':
    case 'json':
      if (r.action === 'show' || param) {
        return [
          handle(async (req, res, next) => {
            const model = await loadModel();
            const rec = await getRecord(conn(), model.slug, String(req.params[param!] ?? ''), { publishedOnly: publishedOnly(req, model), actor: req.userSession?.user ?? null });
            if (!rec) return r.action === 'json' ? jsonError(res, 404, 'RECORD_NOT_FOUND', 'Record not found.') : next();
            const hidden = hiddenFor(req, model);
            if (r.action === 'json') return void res.json({ success: true, data: jsonRecord(rec, hidden), meta: meta() });
            const body = renderView(r.view ? readView(r.view) : defaultTemplate('show', model), viewData(model, rec, hidden, await getDefaultSettings()), rawTokens(model));
            send(req, res, next, r.title || String(rec[titleField(model)] ?? model.label), body, hidden);
          }),
        ];
      }
    // falls through: a JSON route without a :param lists records
    case 'list':
      return [
        handle(async (req, res, next) => {
          const model = await loadModel();
          const hidden = hiddenFor(req, model);
          const result = await listRecords(conn(), model.slug, { ...listQuery(req, r, model, hidden), publishedOnly: publishedOnly(req, model), actor: req.userSession?.user ?? null });
          const totalPages = Math.max(1, Math.ceil(result.total / result.limit));
          if (r.action === 'json') {
            return void res.json({
              success: true,
              data: { items: result.items.map((x) => jsonRecord(x, hidden)), pagination: { total: result.total, page: result.page, limit: result.limit, totalPages } },
              meta: meta(),
            });
          }
          const raw = rawTokens(model);
          // No route shows one record: the names are plain text, not links to nowhere.
          const template = r.view ? readView(r.view) : detail ? defaultTemplate('list', model) : defaultTemplate('list', model).replace(/<a href="\{\{_url\}\}">(.*?)<\/a>/, '$1');
          const slugField = model.fields.find((f) => f.type === 'slug')?.name;
          const site = await getDefaultSettings();
          const items = result.items.map((rec) => {
            const data = viewData(model, rec, hidden, site);
            const key = String((slugField && rec[slugField]) || rec.id);
            data._url = detail ? detail.path.replace(/:[A-Za-z_][A-Za-z0-9_]*/, encodeURIComponent(key)) : '';
            return renderView(template, data, raw);
          });
          const title = r.title || model.label;
          const body = `<h1>${escapeHtml(title)}</h1>\n${items.join('\n') || '<p>Nothing here yet.</p>'}\n${pagination(req, result.page, totalPages)}`;
          send(req, res, next, title, body, hidden);
        }),
      ];
    case 'update':
    case 'delete':
      return [
        handle(async (req, res) => {
          const model = await loadModel();
          const id = String(req.params[param!] ?? '');
          const found = await getRecord(conn(), model.slug, id, { actor: req.userSession?.user ?? null });
          if (!found) return jsonError(res, 404, 'RECORD_NOT_FOUND', 'Record not found.');
          if (r.action === 'delete') {
            await deleteRecord(conn(), model.slug, found.id, { actor: req.userSession?.user ?? null });
            return void res.json({ success: true, data: { deleted: true }, meta: meta() });
          }
          const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
          const extra = r.fields?.length ? Object.keys(body).filter((k) => !r.fields!.includes(k)) : [];
          if (extra.length > 0) throw new SchemaError('VALIDATION_ERROR', 'Some fields are invalid.', 400, extra.map((k) => ({ path: k, message: 'This field cannot be set here.' })));
          // Publishing needs the visitor's own publish permission, never the route's.
          const rec = await updateRecord(conn(), model.slug, found.id, body, { canPublish: canAccessModel(model, req.userSession?.user, 'publish'), actor: req.userSession?.user ?? null });
          res.json({ success: true, data: rec ? jsonRecord(rec, hiddenFor(req, model)) : null, meta: meta() });
        }),
      ];
    case 'plugin':
      return [
        handle(async (req, res, next) => {
          const run = getRouteAction(r.target ?? '');
          const fallback = (status: number, message: string) =>
            sendPage(req, res, next, 'Not available', `<p role="alert" class="mayo-note">${escapeHtml(message)}</p>`, status);
          if (!run) return fallback(503, 'This page is not available right now.');
          const user = req.userSession?.user ?? null;
          let out: unknown;
          try {
            out = await run({
              method: req.method,
              path: req.path,
              params: { ...(req.params as Record<string, string>) },
              query: Object.fromEntries(Object.entries(req.query).filter(([, v]) => typeof v === 'string')) as Record<string, string>,
              body: WRITES.has(req.method) && req.body && typeof req.body === 'object' ? req.body : null,
              viewer: { isMember: user !== null, roleId: user?.roleId ?? null },
            });
          } catch (err) {
            logger.warn({ err, action: r.target, path: r.path }, 'Plugin route action failed');
            return fallback(500, 'Something went wrong on this page.');
          }
          sendPluginResult(req, res, next, out, fallback, r.title);
        }),
      ];
    case 'create': {
      const render = async (req: Request, res: Response, next: NextFunction, status: number, values: Record<string, unknown>, errors: Array<{ path: string; message: string }>) => {
        const model = await loadModel();
        const notice = req.query.sent === '1' && errors.length === 0 ? '<p role="status" class="mayo-note">Thank you, it was saved.</p>' : '';
        const body = renderView(r.view ? readView(r.view) : defaultTemplate('create', model), { form: formHtml(r, model, values, errors) }, (k) => k === 'form');
        sendPage(req, res, next, r.title || model.label, `<h1>${escapeHtml(r.title || model.label)}</h1>\n${notice}${body}`, status);
      };
      return [
        handle(async (req, res, next) => {
          if (req.method !== 'POST') return render(req, res, next, 200, {}, []);
          const model = await loadModel();
          const isJson = req.is('application/json') === 'application/json';
          const raw = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
          const body = isJson ? raw : coerceForm(model, raw, r.fields, (await getDefaultSettings()).timezone);
          const extra = r.fields?.length ? Object.keys(body).filter((k) => !r.fields!.includes(k)) : [];
          try {
            if (extra.length > 0) throw new SchemaError('VALIDATION_ERROR', 'Some fields are invalid.', 400, extra.map((k) => ({ path: k, message: 'This field cannot be set here.' })));
            const rec = await createRecord(conn(), model.slug, body, { canPublish: canAccessModel(model, req.userSession?.user, 'publish'), actor: req.userSession?.user ?? null });
            if (isJson) return void res.status(201).json({ success: true, data: jsonRecord(rec, hiddenFor(req, model)), meta: meta() });
            res.redirect(303, r.target ?? `${r.path}?sent=1`);
          } catch (err) {
            if (!(err instanceof SchemaError) || isJson) throw err;
            const details = Array.isArray(err.details) ? (err.details as Array<{ path: string; message: string }>) : [{ path: '', message: err.message }];
            await render(req, res, next, err.httpStatus, raw, details);
          }
        }),
      ];
    }
  }
}

/** Answers with what a plugin action returned; anything malformed is a 500. */
function sendPluginResult(req: Request, res: Response, next: NextFunction, out: unknown, fallback: (status: number, message: string) => void, title = ''): void {
  const o = (out && typeof out === 'object' ? out : {}) as Record<string, unknown>;
  const status = Number.isInteger(o.status) && (o.status as number) >= 200 && (o.status as number) <= 599 ? (o.status as number) : 200;
  if (typeof o.redirect === 'string') {
    try {
      return res.redirect(302, validateRedirectTarget(o.redirect));
    } catch {
      return fallback(500, 'Something went wrong on this page.');
    }
  }
  if (typeof o.html === 'string') return sendPage(req, res, next, title || 'Page', sanitizePluginHtml(o.html), status);
  if ('json' in o) return void res.status(status).json(o.json ?? null);
  fallback(500, 'Something went wrong on this page.');
}

/** Builds the router for the saved routes. A route that no longer fits (e.g. its model was deleted) is skipped. */
export function buildNoCodeRouter(routes: NoCodeRoute[]): Router {
  const router = Router();
  // A pattern like "/:section/x" must never answer for Mayo's own paths.
  router.use((req, _res, next) => (isReservedPath(req.path) ? next('router') : next()));
  router.use(optionalAuth());
  for (const r of [...routes].sort(specificity)) {
    try {
      const chain = [...rulesFor(r), ...actionFor(r, routes)];
      for (const method of methodsOf(r)) {
        // Every write needs a same-origin request, with or without a session.
        router[method.toLowerCase() as 'get'](r.path, ...(WRITES.has(method) ? [sameOriginOnly] : []), ...chain);
      }
    } catch (err) {
      logger.error({ err, path: r.path }, 'Skipped an invalid no-code route');
    }
  }
  return router;
}

// ---------------------------------------------------------------------------------------------
// Hot reload

const VERSION_NAME = 'no-code-routes';
const VERSION_CHECK_MS = 2_000;
let compiled: Promise<Router> | null = null;
let seenVersion: number | null = null;
let versionCheckedAt = 0;

/** Rebuild on the next request, here and (MAYO_SHARED_STATE=db) on every other server. */
export async function invalidateNoCodeRoutes(): Promise<void> {
  compiled = null;
  const shared = getDbSharedState();
  if (!shared) return;
  await shared.bumpVersion(VERSION_NAME);
  seenVersion = await shared.getVersion(VERSION_NAME); // our own change needs no second rebuild

}

/** Drops the compiled router if another server saved routes since the last check. True when dropped. */
export async function syncNoCodeRoutes(now: number = Date.now()): Promise<boolean> {
  const shared = getDbSharedState();
  if (!shared || now - versionCheckedAt < VERSION_CHECK_MS) return false;
  versionCheckedAt = now;
  const version = await shared.getVersion(VERSION_NAME);
  const changed = seenVersion !== null && version !== seenVersion;
  seenVersion = version;
  if (changed) compiled = null;
  return changed;
}

/** Mounted in app.ts after developer routes and before the theme. */
export function noCodeRoutesHandler(): RequestHandler {
  return (req, res, next) => {
    if (!isSystemInstalled()) return next();
    void (async () => {
      await syncNoCodeRoutes();
      if (!compiled) {
        const build = listNoCodeRoutes(getDatabase()).then(buildNoCodeRouter);
        compiled = build;
        build.catch(() => {
          if (compiled === build) compiled = null;
        });
      }
      (await compiled)(req, res, next);
    })().catch(next);
  };
}

/** Models (with fields) the user can read, for the admin route editor. */
export async function modelsFor(conn: DatabaseConnection, actor: ModelActor) {
  return (await listModels(conn))
    .filter((m) => canAccessModel(m, actor, 'read'))
    .map((m) => ({ slug: m.slug, label: m.label, fields: m.fields.map((f) => ({ name: f.name, label: f.label, type: f.type })) }));
}
