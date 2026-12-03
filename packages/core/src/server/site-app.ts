/**
 * @module site-app.ts
 * @description Developer MVC conventions in the site folder: `routes.ts` maps URLs to
 * `controllers/` methods, guarded by built-in or `middleware/` functions, rendering `views/`.
 * This is trusted code written by the site's developer (unlike plugins, it is not sandboxed).
 * Loaded once at startup; restart Mayo after changing it.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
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

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;

export interface RouteDefinition {
  method: (typeof METHODS)[number];
  /** Express path, e.g. `/products/:slug`. Must not use Mayo's own prefixes (/api, /admin, /setup, /wp-json, …). */
  path: string;
  /** `<File in controllers/>.<method>`, e.g. `ProductController.show`. */
  controller: string;
  /** Run in order before the controller: `auth`, `member`, `role:<role>`, `rateLimit`, or a file name in `middleware/`. */
  middleware?: string[];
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
  /** Model Builder records, read-only, checked against this user's read permission (or the model's public read). */
  models: {
    list: (model: string, query?: Omit<themeApi.GetModelRecordsQuery, 'viewer'>) => Promise<themeApi.ModelRecord[]>;
    get: (model: string, idOrSlug: string) => Promise<themeApi.ModelRecord | null>;
  };
  json: (data: unknown, status?: number) => void;
  html: (body: string, status?: number) => void;
  redirect: (url: string, status?: number) => void;
  /** Renders `views/<view>.html` with `{{key}}` (escaped) and `{{{key}}}` (raw) placeholders. */
  render: (view: string, data?: Record<string, unknown>, status?: number) => void;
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

let siteRoutePatterns: Array<{ method: string; path: string }> = [];
/** Method and path of every route loaded from the site's `routes.ts` (no-code routes must not shadow them). */
export function getSiteRoutePatterns(): Array<{ method: string; path: string }> {
  return siteRoutePatterns;
}

function unauthorized(ctx: ControllerContext): void {
  ctx.json(
    {
      success: false,
      error: { code: 'AUTH_UNAUTHORIZED', message: 'Authentication required. Please sign in.', httpStatus: 401 },
      meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
    },
    401
  );
}

function builtinMiddleware(name: string, viewsDir: string): RequestHandler | null {
  const wrap = (fn: SiteMiddleware) => wrapMiddleware(fn, name, viewsDir);
  if (name === 'auth') return wrap(async (ctx, next) => (ctx.user ? next() : unauthorized(ctx)));
  if (name === 'member') {
    return wrap(async (ctx, next) =>
      ctx.user ? next() : ctx.redirect(`/login?next=${encodeURIComponent(ctx.req.originalUrl)}`)
    );
  }
  if (name.startsWith('role:')) {
    const role = name.slice('role:'.length);
    return wrap(async (ctx, next) => {
      if (!ctx.user) return unauthorized(ctx);
      if (ctx.user.roleId === role || ctx.user.roleId === 'super-admin') return next();
      ctx.json(
        {
          success: false,
          error: { code: 'AUTH_FORBIDDEN', message: `This page needs the '${role}' role.`, httpStatus: 403 },
          meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
        },
        403
      );
    });
  }
  if (name === 'rateLimit') {
    return createRateLimiter({ name: 'site-routes', max: getEnvConfig().PUBLIC_RATE_LIMIT_MAX, windowMs: 60_000 });
  }
  return null;
}

function contextFor(req: Request, res: Response, viewsDir: string): ControllerContext {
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
  };
  // Pages that depend on who is signed in must never be shared by a cache.
  if (user) res.setHeader('Cache-Control', 'private, no-store');
  res.locals.mayoCtx = ctx;
  return ctx;
}

function wrapMiddleware(fn: SiteMiddleware, name: string, viewsDir: string): RequestHandler {
  return (req, res, next) => {
    let continued = false;
    Promise.resolve(fn(contextFor(req, res, viewsDir), async () => void (continued = true)))
      .then(() => {
        if (continued && !res.headersSent) next();
        else if (!res.headersSent) next(new Error(`Middleware '${name}' neither called next() nor sent a response.`));
      })
      .catch(next);
  };
}

/**
 * Builds an Express router from `<siteDir>/routes.(ts|js|mjs)`, or returns null when there is none.
 * Every mistake (bad route, reserved path, missing controller/method/middleware) throws at startup.
 * `guards` run before every developer route (the app passes its CSRF origin check).
 */
export async function loadSiteRoutes(siteDir: string, guards: RequestHandler[] = []): Promise<Router | null> {
  siteRoutePatterns = [];
  const routesFile = findSiteFile(siteDir, 'routes');
  if (!routesFile) return null;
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
    const where = `route #${index + 1} (${route.method} ${route.path})`;
    if (isReservedPath(route.path)) fail(`${where} uses a path reserved by Mayo (/api, /admin, /setup, /wp-json, /uploads, …). Pick another path.`);

    const [controllerName, methodName] = route.controller.split('.') as [string, string];
    const mod = await load('controllers', controllerName, where);
    const exported = mod.default ?? mod[controllerName];
    const isClass = typeof exported === 'function' && /^class[\s{]/.test(Function.prototype.toString.call(exported));
    const instance = (isClass ? new (exported as new () => object)() : exported) as Record<string, unknown> | undefined;
    const handler = instance?.[methodName];
    if (typeof handler !== 'function') fail(`${where}: controllers/${controllerName} has no "${methodName}" function.`);

    const chain: RequestHandler[] = [];
    for (const name of route.middleware) {
      const builtin = builtinMiddleware(name, viewsDir);
      if (builtin) {
        chain.push(builtin);
        continue;
      }
      const fn = (await load('middleware', name, where)).default;
      if (typeof fn !== 'function') fail(`${where}: middleware/${name} must default-export a function (ctx, next) => …`);
      chain.push(wrapMiddleware(fn as SiteMiddleware, name, viewsDir));
    }

    const action: RequestHandler = (req, res, next) => {
      const ctx = contextFor(req, res, viewsDir);
      Promise.resolve((handler as ControllerHandler).call(instance, ctx))
        .then((out) => {
          if (res.headersSent) return;
          if (typeof out === 'string') ctx.html(out);
          else if (out !== undefined) ctx.json(out);
          else next();
        })
        .catch(next);
    };

    try {
      router[route.method.toLowerCase() as 'get'](route.path, ...guards, ...chain, action);
      siteRoutePatterns.push({ method: route.method, path: route.path });
    } catch (err) {
      fail(`${where}: invalid path (${err instanceof Error ? err.message : String(err)}).`);
    }
  }
  return router;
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
      return parsed.success ? [parsed.data] : [];
    });
  } catch {
    return [];
  }
}
