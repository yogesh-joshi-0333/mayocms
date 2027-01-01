/**
 * @module site-app.ts
 * @description Developer MVC conventions in the site folder: `routes.ts` maps URLs to
 * `controllers/` methods, guarded by built-in or `middleware/` functions, rendering `views/`.
 * This is trusted code written by the site's developer (unlike plugins, it is not sandboxed).
 * Loaded at startup; outside production `watchSiteFiles` reloads it when files change.
 */

import { getDatabase } from './db/client.js';
import { canAccessModel, createRecord, deleteRecord, getModel, updateRecord, type ModelAction } from './services/schema/model-service.js';
import { SchemaError } from './services/schema/schema-service.js';
import { createReadStream, existsSync, readFileSync, realpathSync, statSync, watch, type FSWatcher } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import type { Readable } from 'node:stream';
import { Router, type Request, type RequestHandler, type Response } from 'express';
import { z } from 'zod';
import * as themeApi from './theme-api.js';
import { getEnvConfig } from './config/env.js';
import { findSiteFile, importSiteModule } from './config/site-config.js';
import { optionalAuth } from './middleware/auth.js';
import { createRateLimiter } from './middleware/rate-limit.js';
import type { UserSession } from './services/auth/auth-service.js';
import { isReservedPath } from './services/content/redirect-service.js';
import { escapeHtml } from './services/content/tiptap-html.js';
import { API_VERSION } from './http/api-version.js';
import { can } from './services/auth/policy.js';
import { getDeveloperRoutePatterns, patternCovers, setDeveloperRoutePatterns, type DeveloperRoutePattern } from './services/routes/developer-patterns.js';
import { listPluginPages } from './services/plugins/plugin-pages.js';

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;

/** One field of a `validate` spec: a type name, with `?` for optional. Values are coerced (`"3"` → `3` for `int`). */
export type ValidateFieldType = 'string' | 'number' | 'int' | 'boolean' | 'email' | 'url' | 'slug' | 'string[]' | 'number[]';
export type ValidateSpec = Partial<Record<'body' | 'query' | 'params', Record<string, ValidateFieldType | `${ValidateFieldType}?`> | { safeParse: (value: unknown) => unknown }>>;

export interface RouteDefinition {
  method: (typeof METHODS)[number];
  /** Express path, e.g. `/products/:slug`. Must not use Mayo's own prefixes (/api, /admin, /setup, /wp-json, …). */
  path: string;
  /** `<File in controllers/>.<method>`, e.g. `ProductController.show`. */
  controller: string;
  /**
   * Run in order before the controller: `auth`, `member`, `role:<role>`, `permission:<permission>`,
   * `rateLimit`, `rateLimit:<n>[/s|/m|/h]`, or a file name in `middleware/`.
   */
  middleware?: string[];
  /** Unique route name, e.g. `products.show`. Shown in the route table; duplicates refuse to load. */
  name?: string;
  /** Literal prefix put in front of `path`, e.g. group `/shop` + path `/orders` serves `/shop/orders`. */
  group?: string;
  /** Param patterns, e.g. `{ id: '[0-9]+' }`. A value that does not match falls through to the next route (404 if none). */
  where?: Record<string, string | RegExp>;
  /**
   * Checked before the controller; a failure answers 422 with `details`. Each part is either a field
   * spec (`{ title: 'string', qty: 'int', note: 'string?' }`, unknown fields are dropped) or any
   * zod-like schema with `safeParse` when the site imports zod itself.
   */
  validate?: ValidateSpec;
  /** Seconds a shared cache may keep an anonymous GET answer (`Cache-Control: public, max-age=<n>`). Signed-in answers stay private. */
  cache?: number;
}

/** Typed identity for `routes.ts`: `export default defineRoutes([...])`. */
export function defineRoutes(routes: RouteDefinition[]): RouteDefinition[] {
  return routes;
}

/** Throw from a controller or middleware to answer with this status and error envelope. */
export class HttpError extends Error {
  public readonly httpStatus: number;
  public readonly code: string;
  constructor(httpStatus: number, code: string, message: string) {
    super(message);
    this.name = 'HttpError';
    this.httpStatus = httpStatus;
    this.code = code;
  }
}

export interface ControllerContext {
  req: Request;
  res: Response;
  params: Record<string, string>;
  query: Request['query'];
  body: unknown;
  /** The signed-in user, or null. */
  user: UserSession['user'] | null;
  /** Pass to theme calls (`theme.getPosts({ viewer })`) so members-only posts unlock for members. */
  viewer: themeApi.ThemeViewer;
  /** Read-only content API, the same one themes use (`mayocms/theme`). */
  theme: typeof themeApi;
  /**
   * Model Builder records, with this user's permissions: reading needs `read` (or the model's public read),
   * writing needs `create`, `update` or `delete`, and owner-only models keep each person to their own.
   * A refused write throws an error with `httpStatus` 403.
   */
  models: {
    list: (model: string, query?: Omit<themeApi.GetModelRecordsQuery, 'viewer'>) => Promise<themeApi.ModelRecord[]>;
    get: (model: string, idOrSlug: string) => Promise<themeApi.ModelRecord | null>;
    create: (model: string, data: Record<string, unknown>) => Promise<themeApi.ModelRecord>;
    /** null when there is no such record that this user may change. */
    update: (model: string, id: string, data: Record<string, unknown>) => Promise<themeApi.ModelRecord | null>;
    delete: (model: string, id: string) => Promise<boolean>;
  };
  json: (data: unknown, status?: number) => void;
  html: (body: string, status?: number) => void;
  redirect: (url: string, status?: number) => void;
  /** Renders `views/<view>.html` with `{{key}}` (escaped) and `{{{key}}}` (raw) placeholders. */
  render: (view: string, data?: Record<string, unknown>, status?: number) => void;
  /** Sets a response header before answering. */
  header: (name: string, value: string) => void;
  /** Sets a cookie (HttpOnly, SameSite=Lax, path `/` unless overridden). */
  cookie: (name: string, value: string, options?: { maxAge?: number; httpOnly?: boolean; sameSite?: 'lax' | 'strict' | 'none'; path?: string }) => void;
  /** Redirects to the same-site Referer, or to `fallback` when there is none (never off-site). */
  back: (fallback?: string, status?: number) => void;
  /** Throws an HttpError 404 with this message. */
  notFound: (message?: string) => never;
  /** Builds an HttpError to throw: `throw ctx.httpError(403, 'NOPE', 'Not allowed.')`. */
  httpError: (httpStatus: number, code: string, message: string) => HttpError;
  /** Sends a file from inside the site folder (paths that escape it are refused). */
  file: (relativePath: string, options?: { download?: boolean; contentType?: string }) => void;
  /** Sends a string, Buffer or readable stream with this content type. */
  stream: (body: string | Buffer | Readable, contentType: string, status?: number) => void;
}

export type ControllerHandler = (ctx: ControllerContext) => unknown;
/** Call `await next()` to continue; respond through `ctx` (or throw) to stop. */
export type SiteMiddleware = (ctx: ControllerContext, next: () => Promise<void>) => unknown;

const RouteSchema = z
  .object({
    method: z.string().transform((m) => m.toUpperCase()).pipe(z.enum(METHODS)),
    path: z.string().regex(/^\/[^\s?#]*$/, 'must start with "/" and contain no spaces, "?" or "#"'),
    controller: z.string().regex(/^[A-Za-z][A-Za-z0-9_]*\.[A-Za-z_][A-Za-z0-9_]*$/, 'must look like "ProductController.show"'),
    middleware: z.array(z.string()).default([]),
    name: z
      .string()
      .regex(/^[a-z][a-z0-9_-]*(\.[a-z][a-z0-9_-]*)*$/i, 'must look like "products.show"')
      .optional(),
    group: z
      .string()
      .regex(/^\/[a-z0-9](?:[a-z0-9\-_]|\/(?=[a-z0-9]))*$/i, 'must be a literal prefix like "/shop" (no params, no trailing "/")')
      .optional(),
    where: z.record(z.string(), z.union([z.string().min(1).max(200), z.instanceof(RegExp)])).optional(),
    validate: z
      .object({ body: z.unknown().optional(), query: z.unknown().optional(), params: z.unknown().optional() })
      .strict()
      .optional(),
    cache: z.number().int().min(0).max(31_536_000).optional(),
  })
  .strict();

const FILE_NAME = /^[A-Za-z][A-Za-z0-9_-]*$/;
const VIEW_NAME = /^[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)*$/;

/** Looks up `a.b.c` in data using own properties only. */
function lookup(data: Record<string, unknown>, path: string): unknown {
  let value: unknown = data;
  for (const key of path.split('.')) {
    if (value === null || typeof value !== 'object' || !Object.hasOwn(value, key)) return undefined;
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}

/**
 * Same `{{token}}` syntax as HTML-template themes, plus dotted paths and `{{{raw}}}`.
 * `allowRaw` limits which keys `{{{key}}}` may print unescaped (others are escaped); default all.
 */
export function renderView(template: string, data: Record<string, unknown>, allowRaw?: (key: string) => boolean): string {
  return template.replace(/\{\{\{\s*([\w.]+)\s*\}\}\}|\{\{\s*([\w.]+)\s*\}\}/g, (_m, raw?: string, escaped?: string) => {
    const value = lookup(data, (raw ?? escaped)!);
    const text = value === undefined || value === null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
    return raw && (!allowRaw || allowRaw(raw)) ? text : escapeHtml(text);
  });
}

/** Method, path and name of every route loaded from the site's `routes.ts` (no-code routes must not shadow them). */
export function getSiteRoutePatterns(): DeveloperRoutePattern[] {
  return getDeveloperRoutePatterns();
}

function unauthorized(ctx: ControllerContext): void {
  ctx.json(
    {
      success: false,
      error: { code: 'AUTH_UNAUTHORIZED', message: 'Authentication required. Please sign in.', httpStatus: 401 },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    },
    401
  );
}

const errorEnvelope = (code: string, message: string, httpStatus: number, details?: unknown) => ({
  success: false,
  error: { code, message, httpStatus, ...(details ? { details } : {}) },
  meta: { timestamp: new Date().toISOString(), version: API_VERSION },
});

/** Answers a thrown HttpError (or any error carrying httpStatus + code); false when it is not one. */
function sendHttpError(err: unknown, res: Response): boolean {
  const e = err as { httpStatus?: unknown; code?: unknown; message?: unknown } | null;
  if (!e || !Number.isInteger(e.httpStatus) || (e.httpStatus as number) < 400 || (e.httpStatus as number) > 599 || typeof e.code !== 'string') return false;
  if (!res.headersSent) res.status(e.httpStatus as number).json(errorEnvelope(e.code, String(e.message ?? 'Error'), e.httpStatus as number));
  return true;
}

const FIELD_TYPES = new Set(['string', 'number', 'int', 'boolean', 'email', 'url', 'slug', 'string[]', 'number[]']);

/** A number as sent, or NaN: `null`, `""`, `true` and `"0x10"` are not numbers here. */
const asNumber = (v: unknown): number =>
  typeof v === 'number' ? v : typeof v === 'string' && /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(v.trim()) ? Number(v) : NaN;

/** Checks one validate part; returns the coerced value, or pushes details and returns undefined. */
function validatePart(
  part: string,
  spec: unknown,
  value: unknown,
  details: Array<{ path: string; code: string; message: string }>
): unknown {
  if (spec && typeof spec === 'object' && typeof (spec as { safeParse?: unknown }).safeParse === 'function') {
    let out: { success: boolean; data?: unknown; error?: { issues?: Array<{ path: unknown[]; message: string; code?: string }> } };
    try {
      out = (spec as { safeParse: (v: unknown) => typeof out }).safeParse(value);
    } catch {
      details.push({ path: part, code: 'invalid', message: `${part} is invalid.` });
      return undefined;
    }
    if (out && out.success) return out.data;
    const issues = out?.error?.issues ?? [];
    if (issues.length === 0) details.push({ path: part, code: 'invalid', message: `${part} is invalid.` });
    for (const issue of issues) {
      details.push({ path: [part, ...(issue.path ?? []).map(String)].join('.'), code: issue.code ?? 'invalid', message: issue.message });
    }
    return undefined;
  }
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    details.push({ path: part, code: 'invalid_spec', message: `validate.${part} must be a field spec or a zod-like schema.` });
    return undefined;
  }
  const input = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  const out: Record<string, unknown> = {};
  for (const [field, rawType] of Object.entries(spec as Record<string, unknown>)) {
    const type = String(rawType);
    const optional = type.endsWith('?');
    const base = optional ? type.slice(0, -1) : type;
    const path = `${part}.${field}`;
    if (!FIELD_TYPES.has(base)) {
      details.push({ path, code: 'invalid_spec', message: `Unknown validate type "${type}" (use string, number, int, boolean, email, url, slug, string[] or number[], with ? for optional).` });
      continue;
    }
    const v = input[field];
    if (v === undefined || v === null || v === '') {
      if (!optional) details.push({ path, code: 'required', message: `${field} is required.` });
      continue;
    }
    const bad = (message: string) => details.push({ path, code: 'invalid_type', message });
    switch (base) {
      case 'string':
        if (typeof v === 'string') out[field] = v;
        else if (typeof v === 'number' || typeof v === 'boolean') out[field] = String(v);
        else bad(`${field} must be a string.`);
        break;
      case 'number':
      case 'int': {
        const n = asNumber(v);
        if (!Number.isFinite(n) || (base === 'int' && !Number.isInteger(n))) bad(`${field} must be ${base === 'int' ? 'a whole number' : 'a number'}.`);
        else out[field] = n;
        break;
      }
      case 'boolean':
        if (typeof v === 'boolean') out[field] = v;
        else if (v === 'true' || v === '1') out[field] = true;
        else if (v === 'false' || v === '0') out[field] = false;
        else bad(`${field} must be true or false.`);
        break;
      case 'email':
        if (typeof v === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) out[field] = v;
        else bad(`${field} must be an email address.`);
        break;
      case 'url': {
        let ok = false;
        try {
          ok = typeof v === 'string' && ['http:', 'https:'].includes(new URL(v).protocol);
        } catch {
          ok = false;
        }
        if (ok) out[field] = v;
        else bad(`${field} must be an http(s) URL.`);
        break;
      }
      case 'slug':
        if (typeof v === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(v)) out[field] = v;
        else bad(`${field} must be a slug (lowercase letters, numbers and "-").`);
        break;
      case 'string[]':
        if (Array.isArray(v) && v.every((x) => typeof x === 'string')) out[field] = v;
        else if (typeof v === 'string') out[field] = [v];
        else bad(`${field} must be a list of strings.`);
        break;
      case 'number[]': {
        const list = Array.isArray(v) ? v : [v];
        const nums = list.map(asNumber);
        if (nums.every((n) => Number.isFinite(n))) out[field] = nums;
        else bad(`${field} must be a list of numbers.`);
        break;
      }
    }
  }
  return out;
}

function builtinMiddleware(name: string, viewsDir: string, siteDir: string, routeLabel: string): RequestHandler | null {
  const wrap = (fn: SiteMiddleware) => wrapMiddleware(fn, name, viewsDir, siteDir);
  if (name === 'auth') return wrap(async (ctx, next) => (ctx.user ? next() : unauthorized(ctx)));
  if (name === 'member') {
    return wrap(async (ctx, next) =>
      ctx.user ? next() : ctx.redirect(`/login?next=${encodeURIComponent(ctx.req.originalUrl)}`)
    );
  }
  if (name.startsWith('role:')) {
    const role = name.slice('role:'.length);
    if (!/^[a-z][a-z0-9_-]*$/.test(role)) {
      throw new Error(`middleware "${name}" must look like "role:editor".`);
    }
    return wrap(async (ctx, next) => {
      if (!ctx.user) return unauthorized(ctx);
      if (ctx.user.roleId === role || ctx.user.roleId === 'super-admin') return next();
      ctx.json(
        {
          success: false,
          error: { code: 'AUTH_FORBIDDEN', message: `This page needs the '${role}' role.`, httpStatus: 403 },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        },
        403
      );
    });
  }
  if (name.startsWith('permission:')) {
    const permission = name.slice('permission:'.length);
    if (!/^[a-z][a-z0-9_-]*(:[a-z0-9][a-z0-9_-]*)+$/.test(permission)) {
      throw new Error(`middleware "${name}" must look like "permission:settings:manage".`);
    }
    return wrap(async (ctx, next) => {
      if (!ctx.user) return unauthorized(ctx);
      if (can(ctx.user, permission)) return next();
      ctx.json(errorEnvelope('AUTH_FORBIDDEN', `This page needs the '${permission}' permission.`, 403), 403);
    });
  }
  if (name === 'rateLimit') {
    return createRateLimiter({ name: 'site-routes', max: () => getEnvConfig().PUBLIC_RATE_LIMIT_MAX, windowMs: 60_000 });
  }
  const limited = /^rateLimit:(\d+)(?:\/(s|m|h))?$/.exec(name);
  if (limited) {
    const max = Number(limited[1]);
    if (max < 1 || max > 100_000) throw new Error(`middleware "${name}": the limit must be between 1 and 100000.`);
    const windowMs = limited[2] === 's' ? 1_000 : limited[2] === 'h' ? 3_600_000 : 60_000;
    return createRateLimiter({ name: `site-route:${routeLabel}`, max, windowMs });
  }
  if (name.includes(':')) {
    throw new Error(`unknown built-in middleware "${name}" (use auth, member, role:<role>, permission:<permission>, rateLimit or rateLimit:<n>/m).`);
  }
  return null;
}

/** The model, when this user may do `action` on it. */
async function writable(slug: string, action: ModelAction, user: UserSession['user'] | null) {
  const def = await getModel(getDatabase(), slug);
  if (!def || !canAccessModel(def, user, action)) {
    throw new SchemaError('AUTH_FORBIDDEN', `You need the model:${slug}:${action} permission.`, 403);
  }
  return def;
}

const FILE_TYPES: Record<string, string> = {
  '.txt': 'text/plain; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.csv': 'text/csv; charset=utf-8',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.zip': 'application/zip',
};

function contextFor(req: Request, res: Response, viewsDir: string, siteDir: string): ControllerContext {
  const cached = res.locals.mayoCtx as ControllerContext | undefined;
  if (cached) {
    cached.params = req.params as Record<string, string>; // a fall-through route has its own params
    return cached;
  }
  const user = req.userSession?.user ?? null;
  const ctx: ControllerContext = {
    req,
    res,
    params: req.params as Record<string, string>,
    query: req.query,
    body: req.body as unknown,
    user,
    viewer: { isMember: user !== null, user },
    theme: themeApi,
    models: {
      list: (model, query = {}) => themeApi.getModelRecords(model, { ...query, viewer: { user } }),
      get: (model, idOrSlug) => themeApi.getModelRecord(model, idOrSlug, { user }),
      create: async (model, data) => {
        const def = await writable(model, 'create', user);
        return createRecord(getDatabase(), def.slug, data, { actor: user, canPublish: canAccessModel(def, user, 'publish') });
      },
      update: async (model, id, data) => {
        const def = await writable(model, 'update', user);
        return updateRecord(getDatabase(), def.slug, id, data, { actor: user, canPublish: canAccessModel(def, user, 'publish') });
      },
      delete: async (model, id) => {
        const def = await writable(model, 'delete', user);
        return deleteRecord(getDatabase(), def.slug, id, { actor: user });
      },
    },
    json: (data, status = 200) => void res.status(status).json(data),
    html: (body, status = 200) => void res.status(status).type('text/html; charset=utf-8').send(body),
    redirect: (url, status = 302) => res.redirect(status, url),
    render: (view, data = {}, status = 200) => {
      if (!VIEW_NAME.test(view)) throw new Error(`Invalid view name "${view}". Use letters, numbers, "-", "_" and "/".`);
      const file = join(viewsDir, ...view.split('/')) + '.html';
      if (!existsSync(file)) throw new Error(`View not found: views/${view}.html`);
      ctx.html(renderView(readFileSync(file, 'utf8'), data), status);
    },
    header: (name, value) => void res.setHeader(name, value),
    cookie: (name, value, options = {}) =>
      void res.cookie(name, value, {
        httpOnly: options.httpOnly ?? true,
        sameSite: options.sameSite ?? 'lax',
        path: options.path ?? '/',
        secure: req.secure,
        ...(options.maxAge !== undefined ? { maxAge: options.maxAge * 1000 } : {}),
      }),
    back: (fallback = '/', status = 302) => {
      const referer = req.get('referer');
      let target = fallback;
      if (referer) {
        try {
          const url = new URL(referer, `${req.protocol}://${req.get('host') ?? 'localhost'}`);
          if (url.host === req.get('host')) target = url.toString();
        } catch {
          target = fallback;
        }
      }
      res.redirect(status, target);
    },
    notFound: (message = 'Not found.') => {
      throw new HttpError(404, 'NOT_FOUND', message);
    },
    httpError: (httpStatus, code, message) => new HttpError(httpStatus, code, message),
    file: (relativePath, options = {}) => {
      const root = resolve(siteDir);
      const file = resolve(root, relativePath);
      if (file !== root && !file.startsWith(root + sep)) throw new HttpError(403, 'AUTH_FORBIDDEN', 'That file is outside the site folder.');
      if (!existsSync(file) || !statSync(file).isFile()) throw new HttpError(404, 'NOT_FOUND', 'File not found.');
      // A symlink inside the site folder must not lead outside it.
      const realRoot = realpathSync(root);
      const realFile = realpathSync(file);
      if (realFile !== realRoot && !realFile.startsWith(realRoot + sep)) throw new HttpError(403, 'AUTH_FORBIDDEN', 'That file is outside the site folder.');
      res.setHeader('Content-Type', options.contentType ?? FILE_TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream');
      res.setHeader('Content-Length', String(statSync(realFile).size));
      if (options.download) res.setHeader('Content-Disposition', `attachment; filename="${file.split(sep).at(-1)}"`);
      res.locals.mayoSent = true;
      const stream = createReadStream(realFile);
      stream.on('error', () => res.destroy());
      stream.pipe(res);
    },
    stream: (body, contentType, status = 200) => {
      res.locals.mayoSent = true;
      res.status(status).setHeader('Content-Type', contentType);
      if (typeof body === 'string' || Buffer.isBuffer(body)) res.send(body);
      else {
        body.on('error', () => res.destroy());
        body.pipe(res);
      }
    },
  };
  // Pages that depend on who is signed in must never be shared by a cache.
  if (user) res.setHeader('Cache-Control', 'private, no-store');
  res.locals.mayoCtx = ctx;
  return ctx;
}

function wrapMiddleware(fn: SiteMiddleware, name: string, viewsDir: string, siteDir: string): RequestHandler {
  return (req, res, next) => {
    let continued = false;
    Promise.resolve()
      .then(() => fn(contextFor(req, res, viewsDir, siteDir), async () => void (continued = true)))
      .then(() => {
        if (continued && !res.headersSent) next();
        else if (!res.headersSent) next(new Error(`Middleware '${name}' neither called next() nor sent a response.`));
      })
      .catch((err: unknown) => {
        if (!sendHttpError(err, res)) next(err);
      });
  };
}

/**
 * Builds an Express router from `<siteDir>/routes.(ts|js|mjs)`, or returns null when there is none.
 * Every mistake (bad route, reserved path, missing controller/method/middleware) throws at startup.
 * `guards` run before every developer route (the app passes its CSRF origin check).
 */
export async function loadSiteRoutes(siteDir: string, guards: RequestHandler[] = []): Promise<Router | null> {
  const routesFile = findSiteFile(siteDir, 'routes');
  if (!routesFile) {
    setDeveloperRoutePatterns([]);
    return null;
  }
  // Published only after the whole file loaded, so a failed hot reload keeps the old list.
  const patterns: DeveloperRoutePattern[] = [];
  const names = new Set<string>();
  const fail = (msg: string): never => {
    throw new Error(`${routesFile}: ${msg}`);
  };

  const table = (await importSiteModule(routesFile)).default;
  if (!Array.isArray(table)) fail('the default export must be an array of routes, e.g. [{ method: "GET", path: "/hello", controller: "HelloController.index" }].');

  const viewsDir = resolve(siteDir, 'views');
  const modules = new Map<string, Record<string, unknown>>();
  const load = async (folder: 'controllers' | 'middleware', name: string, where: string) => {
    if (!FILE_NAME.test(name)) fail(`${where}: invalid ${folder} name "${name}".`);
    const key = `${folder}${sep}${name}`;
    if (!modules.has(key)) {
      const file = findSiteFile(join(siteDir, folder), name);
      if (!file) fail(`${where}: ${folder}/${name}.ts (or .js/.mjs) not found.`);
      modules.set(key, await importSiteModule(file!));
    }
    return modules.get(key)!;
  };

  const router = Router();
  // Never let a broad developer pattern (e.g. "/:slug") answer for Mayo's own paths.
  router.use((req, _res, next) => (isReservedPath(req.path) ? next('router') : next()));
  router.use(optionalAuth());

  for (const [index, entry] of (table as unknown[]).entries()) {
    const parsed = RouteSchema.safeParse(entry);
    if (!parsed.success) fail(`route #${index + 1}: ${parsed.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}`);
    const route = parsed.data!;
    const fullPath = route.group ? `${route.group}${route.path === '/' ? '' : route.path}` : route.path;
    const where = `route #${index + 1} (${route.method} ${fullPath})`;
    if (isReservedPath(fullPath)) fail(`${where} uses a path reserved by Mayo (/api, /admin, /setup, /wp-json, /uploads, …). Pick another path.`);
    if (route.name) {
      if (names.has(route.name)) fail(`${where}: duplicate route name "${route.name}"; names must be unique.`);
      names.add(route.name);
    }
    if (route.cache !== undefined && route.method !== 'GET') fail(`${where}: cache only applies to GET routes.`);
    // A validate spec is checked once at load, like where: a typo'd field type
    // must not become a 422 on every request.
    for (const [part, spec] of Object.entries(route.validate ?? {})) {
      if (spec && typeof spec === 'object' && typeof (spec as { safeParse?: unknown }).safeParse === 'function') continue;
      if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
        fail(`${where}: validate.${part} must be a field spec or a zod-like schema.`);
      }
      for (const [field, rawType] of Object.entries(spec as Record<string, unknown>)) {
        const type = String(rawType);
        const base = type.endsWith('?') ? type.slice(0, -1) : type;
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(field) || ['__proto__', 'constructor', 'prototype'].includes(field)) {
          fail(`${where}: validate.${part} has an invalid field name "${field}".`);
        }
        if (!FIELD_TYPES.has(base)) {
          fail(`${where}: validate.${part}.${field} has unknown type "${type}" (use string, number, int, boolean, email, url, slug, string[] or number[], with ? for optional).`);
        }
      }
    }
    const paramNames = [...fullPath.matchAll(/:([A-Za-z_][A-Za-z0-9_]*)/g)].map((m) => m[1]!);
    if (new Set(paramNames).size !== paramNames.length) fail(`${where}: each :param name may appear only once.`);
    const wherePatterns: Array<[string, RegExp]> = [];
    for (const [param, pattern] of Object.entries(route.where ?? {})) {
      if (!paramNames.includes(param)) fail(`${where}: where has "${param}", but the path has no :${param} param.`);
      try {
        const source = pattern instanceof RegExp ? pattern.source : pattern;
        const flags = pattern instanceof RegExp ? pattern.flags.replace(/[gy]/g, '') : '';
        wherePatterns.push([param, new RegExp(`^(?:${source})$`, flags)]);
      } catch {
        fail(`${where}: where pattern for :${param} is not a valid regular expression.`);
      }
    }

    const whereRecord = Object.fromEntries(
      Object.entries(route.where ?? {}).map(([param, pattern]) => [
        param,
        pattern instanceof RegExp ? { source: pattern.source, flags: pattern.flags.replace(/[gy]/g, '') } : { source: pattern, flags: '' },
      ])
    );
    // A plugin page already owns this address; a developer pattern covering it
    // (same shape, or broader) would shadow it. A where-narrowed route only
    // shadows the addresses its pattern lets through.
    if (route.method === 'GET') {
      const clash = listPluginPages().find((p) => patternCovers(fullPath, p.path, whereRecord));
      if (clash) fail(`${where} overlaps the plugin page ${clash.path} (plugin "${clash.plugin}"); pick another path or switch that plugin off.`);
    }

    const [controllerName, methodName] = route.controller.split('.') as [string, string];
    const mod = await load('controllers', controllerName, where);
    const exported = mod.default ?? mod[controllerName];
    const isClass = typeof exported === 'function' && /^class[\s{]/.test(Function.prototype.toString.call(exported));
    const instance = (isClass ? new (exported as new () => object)() : exported) as Record<string, unknown> | undefined;
    const handler = instance?.[methodName];
    if (typeof handler !== 'function') fail(`${where}: controllers/${controllerName} has no "${methodName}" function.`);

    const chain: RequestHandler[] = [];
    for (const name of route.middleware) {
      let builtin: RequestHandler | null = null;
      try {
        builtin = builtinMiddleware(name, viewsDir, siteDir, `${route.method} ${fullPath}`);
      } catch (err) {
        fail(`${where}: ${err instanceof Error ? err.message : String(err)}`);
      }
      if (builtin) {
        chain.push(builtin);
        continue;
      }
      const fn = (await load('middleware', name, where)).default;
      if (typeof fn !== 'function') fail(`${where}: middleware/${name} must default-export a function (ctx, next) => …`);
      chain.push(wrapMiddleware(fn as SiteMiddleware, name, viewsDir, siteDir));
    }

    // where runs first: a param outside its pattern is not this route at all, so its
    // guards, auth/permission/rate-limit middleware and custom middleware must not run
    // (and must not spend rate-limit quota) before falling through to the next route.
    const whereGate: RequestHandler = (req, _res, next) => {
      for (const [param, pattern] of wherePatterns) {
        const value = req.params[param];
        if (value !== undefined && !pattern.test(String(value))) return next('route');
      }
      next();
    };

    const action: RequestHandler = (req, res, next) => {
      const ctx = contextFor(req, res, viewsDir, siteDir);
      if (route.validate) {
        const details: Array<{ path: string; code: string; message: string }> = [];
        const parts = { body: req.body as unknown, query: req.query as unknown, params: req.params as unknown };
        const checked: Record<string, unknown> = {};
        for (const part of ['body', 'query', 'params'] as const) {
          if (route.validate[part] !== undefined) checked[part] = validatePart(part, route.validate[part], parts[part], details);
        }
        if (details.length > 0) {
          res.status(422).json(errorEnvelope('VALIDATION_ERROR', 'Some fields are invalid.', 422, details));
          return;
        }
        if ('body' in checked) ctx.body = checked.body;
        if ('query' in checked) ctx.query = checked.query as Request['query'];
        if ('params' in checked) ctx.params = checked.params as Record<string, string>;
      }
      const publicCache = route.cache !== undefined && route.cache > 0 && !ctx.user;
      if (publicCache) res.setHeader('Cache-Control', `public, max-age=${route.cache}`);
      Promise.resolve()
        .then(() => (handler as ControllerHandler).call(instance, ctx))
        .then((out) => {
          if (res.headersSent || res.locals.mayoSent) return;
          if (typeof out === 'string') ctx.html(out);
          else if (out !== undefined) ctx.json(out);
          else {
            // Falling through: the next answer (theme, 404) is not this
            // route's to declare publicly cacheable.
            if (publicCache) res.removeHeader('Cache-Control');
            next();
          }
        })
        .catch((err: unknown) => {
          if (publicCache && !res.headersSent) res.removeHeader('Cache-Control');
          if (!sendHttpError(err, res)) next(err);
        });
    };

    try {
      router[route.method.toLowerCase() as 'get'](fullPath, whereGate, ...guards, ...chain, action);
      patterns.push({ method: route.method, path: fullPath, ...(route.name ? { name: route.name } : {}), ...(wherePatterns.length > 0 ? { where: whereRecord } : {}) });
    } catch (err) {
      fail(`${where}: invalid path (${err instanceof Error ? err.message : String(err)}).`);
    }
  }
  setDeveloperRoutePatterns(patterns);
  return router;
}

/** Site-folder entries whose changes reload the developer app. */
const WATCHED_DIRS = ['controllers', 'middleware', 'views', 'models'];

/**
 * Development hot reload: watches `routes.*`, `controllers/`, `middleware/`, `views/` and `models/`
 * and calls `onChange` (debounced) with the top-level names that changed. Returns a stop function.
 * Folders are watched one by one (recursive), so `data/`, `uploads/` and `node_modules/` cost nothing.
 */
export function watchSiteFiles(siteDir: string, onChange: (changed: Set<string>) => void, debounceMs = 150): () => void {
  const watchers = new Map<string, FSWatcher>();
  let changed = new Set<string>();
  let timer: NodeJS.Timeout | null = null;
  const touch = (top: string) => {
    changed.add(top);
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      const batch = changed;
      changed = new Set();
      onChange(batch);
    }, debounceMs);
    timer.unref();
  };
  const add = (key: string, path: string, recursive: boolean, listener: (file: string | null) => void) => {
    if (watchers.has(key) || !existsSync(path)) return;
    try {
      const w = watch(path, { recursive }, (_event, file) => listener(file === null ? null : String(file)));
      w.on('error', () => {
        w.close();
        watchers.delete(key);
      });
      w.unref();
      watchers.set(key, w);
    } catch {
      // The folder vanished between the check and the watch; the site-folder watcher adds it again.
    }
  };
  const addDir = (dir: string) => add(dir, join(siteDir, dir), true, () => touch(dir));
  add('.', siteDir, false, (file) => {
    if (!file) return;
    if (/^routes\.(ts|js|mjs)$/.test(file)) touch('routes');
    else if (WATCHED_DIRS.includes(file)) {
      addDir(file); // created after startup
      touch(file);
    }
  });
  for (const dir of WATCHED_DIRS) addDir(dir);
  return () => {
    if (timer) clearTimeout(timer);
    for (const w of watchers.values()) w.close();
    watchers.clear();
  };
}

/** The developer routes in `routes.ts` (valid entries only), for the generated AI context. Empty when there is none. */
export async function listSiteRoutes(siteDir: string): Promise<RouteDefinition[]> {
  const routesFile = findSiteFile(siteDir, 'routes');
  if (!routesFile) return [];
  try {
    const table = (await importSiteModule(routesFile)).default;
    if (!Array.isArray(table)) return [];
    return table.flatMap((entry) => {
      const parsed = RouteSchema.safeParse(entry);
      return parsed.success ? [parsed.data as RouteDefinition] : [];
    });
  } catch {
    return [];
  }
}
