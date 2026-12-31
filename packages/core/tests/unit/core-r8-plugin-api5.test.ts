import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PluginManifestSchema } from '../../src/server/services/plugins/plugin-loader.js';
import {
  clearPluginApi,
  mergePluginOpenApi,
  pluginOpenApiDoc,
  registerPluginApi,
} from '../../src/server/services/plugins/plugin-openapi.js';
import { describePluginDeclarations } from '../../src/server/services/plugins/plugin-declarations.js';
import { checkPluginPackage } from '../../src/server/services/plugins/package-check.js';
import { starterPluginFiles } from '../../src/server/services/starters/starter-files.js';
import type { OpenApiDoc } from '../../src/server/http/openapi.js';

const api = {
  routes: [
    {
      method: 'GET',
      path: '/items/:id',
      summary: 'One item',
      access: 'public',
      query: [{ name: 'lang', type: 'string' }],
      response: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    },
    {
      method: 'POST',
      path: '/items',
      summary: 'Create item',
      permission: 'shop:write',
      status: 201,
      request: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
    },
  ],
};
const manifest = (extra: Record<string, unknown> = {}) =>
  PluginManifestSchema.parse({ slug: 'demo-shop', name: 'Demo', version: '1.0.0', permissions: ['rest:register'], api, ...extra });

afterEach(() => clearPluginApi('demo-shop'));

describe('r8 plugin api fragments (138)', () => {
  it('manifest accepts declared routes and refuses unsafe fragments', () => {
    expect(manifest().api?.routes).toHaveLength(2);
    const bad = (routes: unknown) =>
      PluginManifestSchema.safeParse({ slug: 'x', name: 'X', version: '1', api: { routes } }).success;
    expect(bad([{ method: 'GET', path: '/../etc', summary: 'x' }])).toBe(false);
    expect(bad([{ method: 'GET', path: '/a?b=1', summary: 'x' }])).toBe(false);
    expect(bad([{ method: 'GET', path: '/a', summary: 'x' }, { method: 'GET', path: '/a', summary: 'y' }])).toBe(false);
    expect(bad([{ method: 'GET', path: '/a', summary: 'x', access: 'public', permission: 'a:b' }])).toBe(false);
    expect(bad([{ method: 'GET', path: '/a', summary: 'x', response: { $ref: 'https://evil.test/x.json' } }])).toBe(false);
    expect(bad([{ method: 'GET', path: '/a/:id', summary: 'x', query: [{ name: 'id' }] }])).toBe(false);
    let deep: Record<string, unknown> = { type: 'string' };
    for (let i = 0; i < 12; i++) deep = { type: 'object', properties: { a: deep } };
    expect(bad([{ method: 'GET', path: '/a', summary: 'x', response: deep }])).toBe(false);
  });

  it('merges active fragments namespaced, never over core, and clears', () => {
    const core: OpenApiDoc = {
      openapi: '3.1.0',
      info: { title: 'Mayo', version: '1' },
      tags: [{ name: 'system' }],
      paths: { '/api/v1/demo-shop/items': { post: { operationId: 'core' } } },
    };
    registerPluginApi(manifest());
    const merged = mergePluginOpenApi(core);
    const get = merged.paths['/api/v1/demo-shop/items/{id}']!.get as Record<string, unknown>;
    expect(get['x-plugin']).toBe('demo-shop');
    expect(get.security).toEqual([]);
    expect(get.parameters).toEqual([
      { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
      { name: 'lang', in: 'query', required: false, schema: { type: 'string' } },
    ]);
    // Core operation wins the collision; the plugin POST is not merged over it.
    expect(merged.paths['/api/v1/demo-shop/items']!.post!.operationId).toBe('core');
    expect((merged.tags as Array<{ name: string }>).map((t) => t.name)).toContain('plugin:demo-shop');
    expect(core.paths['/api/v1/demo-shop/items/{id}']).toBeUndefined();

    const own = pluginOpenApiDoc('demo-shop')!;
    expect(own.info).toMatchObject({ title: 'Demo API', version: '1.0.0' });
    const post = own.paths['/api/v1/demo-shop/items']!.post as Record<string, unknown>;
    expect(post['x-permissions']).toEqual(['shop:write']);
    expect(post.security).toEqual([{ sessionCookie: [] }, { appPassword: [] }]);
    expect(Object.keys(post.responses as object)).toContain('201');
    clearPluginApi('demo-shop');
    expect(pluginOpenApiDoc('demo-shop')).toBeNull();
  });

  it('consent, package check and starter name the declared routes', () => {
    const decl = describePluginDeclarations(manifest()).find((d) => d.kind === 'api');
    expect(decl?.items.join(' ')).toContain('GET /api/v1/demo-shop/items/:id (public)');
    expect(decl?.items.join(' ')).toContain('POST /api/v1/demo-shop/items (needs shop:write)');

    const dir = mkdtempSync(join(tmpdir(), 'mayo-r8-'));
    try {
      writeFileSync(join(dir, 'index.cjs'), 'module.exports = { register() {} };\n');
      writeFileSync(join(dir, 'plugin.json'), JSON.stringify({ slug: 'demo-shop', name: 'Demo', version: '1.0.0', entry: 'index.cjs', api }));
      expect(checkPluginPackage(dir).errors.join(' ')).toContain('rest:register');
      writeFileSync(
        join(dir, 'plugin.json'),
        JSON.stringify({ slug: 'demo-shop', name: 'Demo', version: '1.0.0', entry: 'index.cjs', permissions: ['rest:register'] })
      );
      expect(checkPluginPackage(dir).warnings.join(' ')).toContain('api.routes');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    const starter = JSON.parse(starterPluginFiles('hello-plugin')['plugin.json']!) as { api?: { routes?: unknown[] } };
    expect(starter.api?.routes).toHaveLength(1);
    expect(PluginManifestSchema.safeParse(JSON.parse(starterPluginFiles('hello-plugin')['plugin.json']!)).success).toBe(true);
  });
});
