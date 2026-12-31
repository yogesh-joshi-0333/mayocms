/**
 * @module services/plugins/plugin-openapi.ts
 * @description Declared plugin REST routes (`api.routes` in plugin.json, task 138):
 * a plugin names the routes it mounts under /api/v1/<slug>, and Mayo publishes
 * them in the served OpenAPI description while the plugin is active. The
 * declaration is documentation only — it grants nothing; mounting still needs
 * the approved `rest:register` permission and the sandbox is unchanged.
 * Schemas are a restricted JSON Schema subset: no $ref, so a fragment can
 * never point a reader (or a code generator) at an outside document.
 */

import { z } from 'zod';
import type { OpenApiDoc } from '../../http/openapi.js';
import { CORE_API_PREFIXES } from './plugin-routes-registry.js';

export interface PluginJsonSchema {
  type?: 'object' | 'array' | 'string' | 'number' | 'integer' | 'boolean' | 'null';
  description?: string;
  format?: string;
  properties?: Record<string, PluginJsonSchema>;
  required?: string[];
  items?: PluginJsonSchema;
  enum?: Array<string | number | boolean | null>;
  additionalProperties?: boolean | PluginJsonSchema;
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const PROPERTY_NAME = /^[A-Za-z0-9_-]{1,64}$/;

const PluginJsonSchemaSchema: z.ZodType<PluginJsonSchema> = z.lazy(() =>
  z
    .object({
      type: z.enum(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null']).optional(),
      description: z.string().max(300).optional(),
      format: z.string().regex(/^[a-z0-9-]{1,32}$/).optional(),
      properties: z
        .record(z.string().regex(PROPERTY_NAME), PluginJsonSchemaSchema)
        .refine((p) => Object.keys(p).length <= 100 && !Object.keys(p).some((k) => FORBIDDEN_KEYS.has(k)), {
          message: 'properties: at most 100, no reserved names.',
        })
        .optional(),
      required: z.array(z.string().regex(PROPERTY_NAME)).max(100).optional(),
      items: PluginJsonSchemaSchema.optional(),
      enum: z.array(z.union([z.string().max(200), z.number(), z.boolean(), z.null()])).max(50).optional(),
      additionalProperties: z.union([z.boolean(), PluginJsonSchemaSchema]).optional(),
    })
    .strict()
);

/** Depth and node caps, so a fragment stays a description, not a payload. */
function schemaTooBig(schema: PluginJsonSchema | undefined, depth = 0, budget = { nodes: 200 }): boolean {
  if (!schema) return false;
  if (depth > 8 || --budget.nodes < 0) return true;
  const children = [
    ...Object.values(schema.properties ?? {}),
    ...(schema.items ? [schema.items] : []),
    ...(typeof schema.additionalProperties === 'object' ? [schema.additionalProperties] : []),
  ];
  return children.some((c) => schemaTooBig(c, depth + 1, budget));
}

const ROUTE_PATH = /^\/(?:[a-z0-9._~-]+|:[a-zA-Z][a-zA-Z0-9_]*)(?:\/(?:[a-z0-9._~-]+|:[a-zA-Z][a-zA-Z0-9_]*))*$/;

export const PluginApiRouteSchema = z
  .object({
    method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']),
    /** Under /api/v1/<slug>: "/" or "/items/:id". No query, no "..", no trailing slash. */
    path: z
      .string()
      .max(200)
      .refine((p) => p === '/' || (ROUTE_PATH.test(p) && !p.includes('..')), 'api route path must look like "/items/:id".'),
    summary: z.string().min(1).max(120),
    description: z.string().max(500).optional(),
    /** "public" (anyone) or "signed-in" (default). A permission implies signed-in. */
    access: z.enum(['public', 'signed-in']).optional(),
    permission: z
      .string()
      .regex(/^[a-z][a-z0-9-]*(?::[a-z0-9-]+)+$/, 'permission must look like "shop:write".')
      .optional(),
    /** Success status the route answers (default 200; 204 has no body). */
    status: z.union([z.literal(200), z.literal(201), z.literal(204)]).optional(),
    query: z
      .array(
        z.object({
          name: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/),
          required: z.boolean().optional(),
          type: z.enum(['string', 'number', 'integer', 'boolean']).optional(),
          description: z.string().max(200).optional(),
        }).strict()
      )
      .max(20)
      .optional(),
    request: PluginJsonSchemaSchema.optional(),
    response: PluginJsonSchemaSchema.optional(),
  })
  .strict()
  .superRefine((route, ctx) => {
    if (route.access === 'public' && route.permission) {
      ctx.addIssue({ code: 'custom', path: ['permission'], message: 'A public route cannot also need a permission.' });
    }
    const params = [...route.path.matchAll(/:([a-zA-Z][a-zA-Z0-9_]*)/g)].map((m) => m[1] as string);
    if (new Set(params).size !== params.length) {
      ctx.addIssue({ code: 'custom', path: ['path'], message: 'Path parameters must be unique.' });
    }
    const queryNames = (route.query ?? []).map((q) => q.name);
    if (new Set(queryNames).size !== queryNames.length || queryNames.some((n) => params.includes(n))) {
      ctx.addIssue({ code: 'custom', path: ['query'], message: 'Query names must be unique and differ from path parameters.' });
    }
    if ((route.method === 'GET' || route.method === 'DELETE') && route.request) {
      ctx.addIssue({ code: 'custom', path: ['request'], message: `${route.method} routes take no request body.` });
    }
    if (route.status === 204 && route.response) {
      ctx.addIssue({ code: 'custom', path: ['response'], message: 'A 204 answer has no body to describe.' });
    }
    for (const field of ['request', 'response'] as const) {
      if (schemaTooBig(route[field])) {
        ctx.addIssue({ code: 'custom', path: [field], message: 'Schema is too deep or too large (max depth 8, 200 nodes).' });
      }
    }
  });

export type PluginApiRoute = z.infer<typeof PluginApiRouteSchema>;

export const PluginApiSchema = z
  .object({ routes: z.array(PluginApiRouteSchema).max(100) })
  .strict()
  .superRefine((api, ctx) => {
    const seen = new Set<string>();
    for (const route of api.routes) {
      const key = `${route.method} ${route.path}`;
      if (seen.has(key)) ctx.addIssue({ code: 'custom', path: ['routes'], message: `Duplicate api route ${key}.` });
      seen.add(key);
    }
  });

export type PluginApiDeclaration = z.infer<typeof PluginApiSchema>;

interface ActiveFragment {
  slug: string;
  name: string;
  version: string;
  routes: PluginApiRoute[];
}

// globalThis, like plugin-routes-registry: the SSR bundle can load its own copy.
const GLOBAL_KEY = '__mayo_plugin_openapi__';
const g = globalThis as unknown as Record<string, Map<string, ActiveFragment> | undefined>;
const active: Map<string, ActiveFragment> = g[GLOBAL_KEY] ?? (g[GLOBAL_KEY] = new Map());

/** Publish a running plugin's declared routes. No declaration = nothing published. */
export function registerPluginApi(manifest: { slug: string; name: string; version: string; api?: PluginApiDeclaration }): void {
  if (!manifest.api?.routes.length) {
    active.delete(manifest.slug);
    return;
  }
  active.set(manifest.slug, {
    slug: manifest.slug,
    name: manifest.name,
    version: manifest.version,
    routes: manifest.api.routes,
  });
}

export function clearPluginApi(slug: string): void {
  active.delete(slug);
}

/** Slugs whose declared routes are currently published, sorted. */
export function publishedPluginApis(): string[] {
  return [...active.keys()].sort();
}

function operationOf(fragment: ActiveFragment, route: PluginApiRoute): Record<string, unknown> {
  const path = `/api/v1/${fragment.slug}${route.path === '/' ? '' : route.path}`;
  const signedIn = route.access !== 'public';
  const status = String(route.status ?? 200);
  const op: Record<string, unknown> = {
    operationId: `plugin_${fragment.slug}_${route.method.toLowerCase()}_${path.replace(/[^A-Za-z0-9]+/g, '_')}`,
    tags: [`plugin:${fragment.slug}`],
    summary: route.summary,
    'x-plugin': fragment.slug,
    parameters: [
      ...[...route.path.matchAll(/:([a-zA-Z][a-zA-Z0-9_]*)/g)].map((m) => ({
        name: m[1],
        in: 'path',
        required: true,
        schema: { type: 'string' },
      })),
      ...(route.query ?? []).map((q) => ({
        name: q.name,
        in: 'query',
        required: q.required ?? false,
        ...(q.description ? { description: q.description } : {}),
        schema: { type: q.type ?? 'string' },
      })),
    ],
    responses: {
      [status]:
        status === '204'
          ? { description: 'Done, no body.' }
          : {
              description: 'Success.',
              ...(route.response
                ? { content: { 'application/json': { schema: route.response } } }
                : {}),
            },
      default: { description: 'Error. Body is `{ success: false, error: { code, message } }`.' },
    },
    security: signedIn ? [{ sessionCookie: [] }, { appPassword: [] }] : [],
  };
  if (route.description) op.description = route.description;
  if (route.permission) op['x-permissions'] = [route.permission];
  if (route.request) {
    op.requestBody = { required: true, content: { 'application/json': { schema: route.request } } };
  }
  return op;
}

function pathsOf(fragment: ActiveFragment): OpenApiDoc['paths'] {
  const paths: OpenApiDoc['paths'] = {};
  for (const route of fragment.routes) {
    const path = `/api/v1/${fragment.slug}${route.path === '/' ? '' : route.path}`.replace(
      /:([a-zA-Z][a-zA-Z0-9_]*)/g,
      '{$1}'
    );
    (paths[path] ??= {})[route.method.toLowerCase()] = operationOf(fragment, route);
  }
  return paths;
}

/**
 * The core description plus every active plugin's declared routes.
 * A plugin operation never replaces a core one, and a slug that is a core
 * prefix (built-in surfaces like /forms are already described) is skipped.
 */
export function mergePluginOpenApi(core: OpenApiDoc): OpenApiDoc {
  if (active.size === 0) return core;
  const doc = structuredClone(core);
  const tags = new Map(((doc.tags as Array<{ name: string; description?: string }> | undefined) ?? []).map((t) => [t.name, t]));
  for (const slug of publishedPluginApis()) {
    if (CORE_API_PREFIXES.has(slug)) continue;
    const fragment = active.get(slug) as ActiveFragment;
    let added = false;
    for (const [path, methods] of Object.entries(pathsOf(fragment))) {
      for (const [method, op] of Object.entries(methods)) {
        if (doc.paths[path]?.[method]) continue;
        (doc.paths[path] ??= {})[method] = op;
        added = true;
      }
    }
    if (added) tags.set(`plugin:${slug}`, { name: `plugin:${slug}`, description: `${fragment.name} ${fragment.version} (plugin)` });
  }
  const sorted: OpenApiDoc['paths'] = {};
  for (const p of Object.keys(doc.paths).sort()) sorted[p] = doc.paths[p] as Record<string, Record<string, unknown>>;
  doc.paths = sorted;
  doc.tags = [...tags.values()].sort((a, b) => a.name.localeCompare(b.name));
  return doc;
}

/** One active plugin's own description, or null when it publishes none. */
export function pluginOpenApiDoc(slug: string): OpenApiDoc | null {
  const fragment = active.get(slug);
  if (!fragment) return null;
  return {
    openapi: '3.1.0',
    info: {
      title: `${fragment.name} API`,
      version: fragment.version,
      description: `Routes the ${fragment.slug} plugin declares under /api/v1/${fragment.slug}.`,
      license: { name: 'MIT' },
    },
    servers: [{ url: '/' }],
    tags: [{ name: `plugin:${slug}`, description: `${fragment.name} ${fragment.version} (plugin)` }],
    paths: pathsOf(fragment),
    components: {
      securitySchemes: {
        sessionCookie: { type: 'apiKey', in: 'cookie', name: 'mayo_session', description: 'Name comes from SESSION_COOKIE_NAME (default mayo_session).' },
        appPassword: { type: 'http', scheme: 'basic', description: 'Application password' },
      },
    },
  };
}
