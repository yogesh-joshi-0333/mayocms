import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { defineRoutes, getSiteRoutePatterns, HttpError, loadSiteRoutes } from '../../src/server/site-app.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

// Tasks 147/148: developer routes v2 (name, group, where, validate, cache,
// permission:/rateLimit: middleware, ctx helpers, HttpError, defineRoutes).

function writeSite(dir: string, files: Record<string, string>): void {
  for (const [rel, body] of Object.entries(files)) {
    const file = join(dir, ...rel.split('/'));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, body);
  }
}

const SITE_FILES: Record<string, string> = {
  'routes.ts': `export default [
  { method: 'GET', path: '/items/:id', controller: 'misc.item', name: 'items.show', where: { id: '[0-9]+' }, cache: 60 },
  { method: 'GET', path: '/items/:slug', controller: 'misc.bySlug', name: 'items.slug' },
  { method: 'POST', path: '/orders', controller: 'misc.order', name: 'orders.create', group: '/shop',
    validate: { body: { title: 'string', qty: 'int', note: 'string?' } } },
  { method: 'GET', path: '/find', controller: 'misc.find', validate: { query: { limit: 'int?', q: 'string' } } },
  { method: 'GET', path: '/admin-area', controller: 'misc.secret', middleware: ['permission:settings:manage'] },
  { method: 'GET', path: '/limited', controller: 'misc.limited', middleware: ['rateLimit:2/m'] },
  { method: 'GET', path: '/helpers', controller: 'misc.helpers' },
  { method: 'GET', path: '/back', controller: 'misc.back' },
  { method: 'GET', path: '/missing', controller: 'misc.missing' },
  { method: 'GET', path: '/teapot', controller: 'misc.teapot' },
  { method: 'GET', path: '/download', controller: 'misc.download' },
  { method: 'GET', path: '/escape', controller: 'misc.escape' },
  { method: 'GET', path: '/stream', controller: 'misc.stream' },
  { method: 'GET', path: '/things/:id', controller: 'misc.item', where: { id: '[0-9]+' }, middleware: ['auth'] },
  { method: 'GET', path: '/things/:slug', controller: 'misc.bySlug' },
  { method: 'GET', path: '/.well-known/assetlinks.json', controller: 'misc.assetlinks' },
  { method: 'GET', path: '/symlink', controller: 'misc.symlink' },
];
`,
  'controllers/misc.mjs': `export default {
  item: (ctx) => ({ id: ctx.params.id }),
  bySlug: (ctx) => ({ slug: ctx.params.slug }),
  order: (ctx) => ctx.json({ body: ctx.body }, 201),
  find: (ctx) => ({ query: ctx.query }),
  secret: () => ({ secret: true }),
  limited: () => ({ ok: true }),
  helpers: (ctx) => { ctx.header('x-made-by', 'mayo'); ctx.cookie('flavour', 'vanilla', { maxAge: 60 }); return { ok: true }; },
  back: (ctx) => ctx.back('/fallback'),
  missing: (ctx) => ctx.notFound('No such thing.'),
  teapot: (ctx) => { throw ctx.httpError(418, 'TEAPOT', 'Short and stout.'); },
  download: (ctx) => ctx.file('files/hello.txt'),
  escape: (ctx) => ctx.file('../outside.txt'),
  stream: (ctx) => ctx.stream('plain text body', 'text/plain'),
  assetlinks: () => [{ relation: ['delegate_permission/common.handle_all_urls'] }],
  symlink: (ctx) => ctx.file('files/link.txt'),
};
`,
  'files/hello.txt': 'hello from a file\n',
};

describe('developer routes v2 (tasks 147/148)', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    fetch(`${baseUrl}${path}`, {
      method,
      redirect: 'manual',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-routes-v2-'));
    writeSite(siteDir, SITE_FILES);
    const outside = join(siteDir, '..', `mayo-outside-${Date.now()}.txt`);
    writeFileSync(outside, 'outside secret\n');
    try { symlinkSync(outside, join(siteDir, 'files', 'link.txt')); } catch { /* no symlink permission (Windows): the escape test below is skipped */ }
    resetRateLimiters();
    const router = await loadSiteRoutes(siteDir);
    const app = express();
    app.use(express.json());
    // Test-only sign-in: x-test-user: <role>:<perm,perm> becomes the session optionalAuth would attach.
    app.use((req, _res, next) => {
      const who = req.get('x-test-user');
      if (who) {
        const cut = who.indexOf(':');
        const roleId = who.slice(0, cut);
        const perms = who.slice(cut + 1);
        (req as { userSession?: unknown }).userSession = {
          sessionId: 'test',
          user: { id: 'u1', username: 'tester', email: 't@example.com', displayName: 'Tester', avatarUrl: null, roleId, permissions: perms ? perms.split(',') : [] },
          expiresAt: new Date(Date.now() + 3600_000),
        };
      }
      next();
    });
    app.use(router!);
    app.use((_req, res) => res.status(404).json({ fallthrough: true }));
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(() => {
    server?.close();
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('where: a param that fails its pattern falls through to the next route', async () => {
    expect(await (await send('GET', '/items/42')).json()).toEqual({ id: '42' });
    expect(await (await send('GET', '/items/blue-widget')).json()).toEqual({ slug: 'blue-widget' });
  });

  it('where: a mismatch skips guards and middleware, so the next route answers', async () => {
    // /things/:id needs sign-in, but only for numeric ids; a slug is the public route's.
    const slug = await send('GET', '/things/hello');
    expect(slug.status).toBe(200);
    expect(await slug.json()).toEqual({ slug: 'hello' });
    expect((await send('GET', '/things/42')).status).toBe(401);
  });

  it('a developer route may answer other well-known addresses', async () => {
    const res = await send('GET', '/.well-known/assetlinks.json');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([{ relation: ['delegate_permission/common.handle_all_urls'] }]);
  });

  it('ctx.file refuses a symlink that points outside the site folder', async () => {
    const res = await send('GET', '/symlink');
    // 404 when the symlink could not be created on this machine; never the outside bytes.
    expect([403, 404]).toContain(res.status);
    expect(await res.text()).not.toContain('outside secret');
  });

  it('cache: anonymous GET carries the declared max-age', async () => {
    const res = await send('GET', '/items/42');
    expect(res.headers.get('cache-control')).toContain('public');
    expect(res.headers.get('cache-control')).toContain('max-age=60');
  });

  it('group: the prefix is part of the served path and the pattern list', async () => {
    const res = await send('POST', '/shop/orders', { title: 'Tea', qty: 2 });
    expect(res.status).toBe(201);
    expect(getSiteRoutePatterns()).toContainEqual(expect.objectContaining({ method: 'POST', path: '/shop/orders', name: 'orders.create' }));
    expect((await send('POST', '/orders', { title: 'Tea', qty: 2 })).status).toBe(404);
  });

  it('validate: a bad body answers 422 with details, a good one is coerced', async () => {
    const bad = await send('POST', '/shop/orders', { qty: 'two' });
    expect(bad.status).toBe(422);
    const payload = (await bad.json()) as { success: boolean; error: { code: string; details: Array<{ path: string }> } };
    expect(payload.success).toBe(false);
    expect(payload.error.code).toBe('VALIDATION_ERROR');
    expect(payload.error.details.map((d) => d.path)).toEqual(expect.arrayContaining(['body.title', 'body.qty']));

    const ok = await send('POST', '/shop/orders', { title: 'Tea', qty: '3' });
    expect(ok.status).toBe(201);
    expect(await ok.json()).toEqual({ body: { title: 'Tea', qty: 3 } });
  });

  it('validate: query values are checked and coerced', async () => {
    expect(await (await send('GET', '/find?q=tea&limit=5')).json()).toEqual({ query: { q: 'tea', limit: 5 } });
    expect((await send('GET', '/find?limit=5')).status).toBe(422);
    expect((await send('GET', '/find?q=tea&limit=many')).status).toBe(422);
  });

  it('permission: middleware needs the named permission', async () => {
    expect((await send('GET', '/admin-area')).status).toBe(401);
    expect((await send('GET', '/admin-area', undefined, { 'x-test-user': 'editor:posts:update' })).status).toBe(403);
    expect((await send('GET', '/admin-area', undefined, { 'x-test-user': 'admin:settings:manage' })).status).toBe(200);
    expect((await send('GET', '/admin-area', undefined, { 'x-test-user': 'super-admin:' })).status).toBe(200);
  });

  it('rateLimit:N/m middleware limits per route', async () => {
    expect((await send('GET', '/limited')).status).toBe(200);
    expect((await send('GET', '/limited')).status).toBe(200);
    expect((await send('GET', '/limited')).status).toBe(429);
  });

  it('ctx helpers: header, cookie, back, notFound, stream, file', async () => {
    const helpers = await send('GET', '/helpers');
    expect(helpers.headers.get('x-made-by')).toBe('mayo');
    expect(helpers.headers.get('set-cookie')).toContain('flavour=vanilla');

    const back = await send('GET', '/back', undefined, { Referer: `${baseUrl}/somewhere` });
    expect(back.status).toBe(302);
    expect(back.headers.get('location')).toBe(`${baseUrl}/somewhere`);
    const noReferer = await send('GET', '/back');
    expect(noReferer.headers.get('location')).toBe('/fallback');

    const missing = await send('GET', '/missing');
    expect(missing.status).toBe(404);
    expect(((await missing.json()) as { error: { message: string } }).error.message).toBe('No such thing.');

    const stream = await send('GET', '/stream');
    expect(stream.headers.get('content-type')).toContain('text/plain');
    expect(await stream.text()).toBe('plain text body');

    const download = await send('GET', '/download');
    expect(download.status).toBe(200);
    expect(await download.text()).toBe('hello from a file\n');

    expect((await send('GET', '/escape')).status).toBe(403);
  });

  it('HttpError thrown through ctx answers with its status and code', async () => {
    const res = await send('GET', '/teapot');
    expect(res.status).toBe(418);
    const payload = (await res.json()) as { success: boolean; error: { code: string; message: string; httpStatus: number } };
    expect(payload).toMatchObject({ success: false, error: { code: 'TEAPOT', message: 'Short and stout.', httpStatus: 418 } });
    expect(new HttpError(404, 'X', 'y')).toBeInstanceOf(Error);
  });

  it('defineRoutes returns the table unchanged', () => {
    const table = [{ method: 'GET' as const, path: '/x', controller: 'misc.item' }];
    expect(defineRoutes(table)).toBe(table);
  });

  it('duplicate route names are a startup error', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mayo-routes-dup-'));
    writeSite(dir, {
      'routes.ts': `export default [
        { method: 'GET', path: '/a', controller: 'misc.item', name: 'same' },
        { method: 'GET', path: '/b', controller: 'misc.item', name: 'same' },
      ];`,
      'controllers/misc.mjs': 'export default { item: () => 1 };',
    });
    await expect(loadSiteRoutes(dir)).rejects.toThrow(/duplicate.*name|name.*same/i);
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('a where pattern for an unknown param, or a broken pattern, is a startup error', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mayo-routes-where-'));
    writeSite(dir, {
      'routes.ts': `export default [{ method: 'GET', path: '/a/:id', controller: 'misc.item', where: { nope: '[0-9]+' } }];`,
      'controllers/misc.mjs': 'export default { item: () => 1 };',
    });
    await expect(loadSiteRoutes(dir)).rejects.toThrow(/where/i);
    writeFileSync(join(dir, 'routes.ts'), `export default [{ method: 'GET', path: '/a/:id', controller: 'misc.item', where: { id: '([' } }];`);
    await expect(loadSiteRoutes(dir)).rejects.toThrow(/where/i);
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('group: a one-letter prefix is a valid group', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mayo-routes-group-'));
    writeSite(dir, {
      'routes.ts': `export default [{ method: 'GET', path: '/orders', controller: 'misc.item', group: '/x' }];`,
      'controllers/misc.mjs': 'export default { item: () => 1 };',
    });
    await expect(loadSiteRoutes(dir)).resolves.toBeTruthy();
    expect(getSiteRoutePatterns()).toContainEqual(expect.objectContaining({ path: '/x/orders' }));
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('middleware: role: with no role, and a duplicate :param, are startup errors', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mayo-routes-mw-'));
    writeSite(dir, {
      'routes.ts': `export default [{ method: 'GET', path: '/a', controller: 'misc.item', middleware: ['role:'] }];`,
      'controllers/misc.mjs': 'export default { item: () => 1 };',
    });
    await expect(loadSiteRoutes(dir)).rejects.toThrow(/role/i);
    writeFileSync(join(dir, 'routes.ts'), `export default [{ method: 'GET', path: '/a/:id/:id', controller: 'misc.item' }];`);
    await expect(loadSiteRoutes(dir)).rejects.toThrow(/param|duplicate/i);
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('validate: an unknown field type is a startup error, not a per-request 422', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mayo-routes-validate-'));
    writeSite(dir, {
      'routes.ts': `export default [{ method: 'POST', path: '/a', controller: 'misc.item', validate: { body: { qty: 'integer' } } }];`,
      'controllers/misc.mjs': 'export default { item: () => 1 };',
    });
    await expect(loadSiteRoutes(dir)).rejects.toThrow(/validate/i);
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('where + validate + cache leftovers at request time', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mayo-routes-leftovers-'));
    writeSite(dir, {
      'routes.ts': `export default [
        { method: 'GET', path: '/opt{/:id}', controller: 'misc.opt', where: { id: '[0-9]+' } },
        { method: 'POST', path: '/nums', controller: 'misc.nums', validate: { body: { ids: 'number[]' } } },
        { method: 'POST', path: '/boom', controller: 'misc.nums', validate: { body: { safeParse: () => { throw new Error('nope'); } } } },
        { method: 'GET', path: '/fall', controller: 'misc.fall', cache: 60 },
      ];`,
      'controllers/misc.mjs': `export default {
        opt: (ctx) => ({ id: ctx.params.id ?? null }),
        nums: (ctx) => ({ body: ctx.body }),
        fall: () => undefined,
      };`,
    });
    const router = await loadSiteRoutes(dir);
    const app = express();
    app.use(express.json());
    app.use(router!);
    app.use((_req, res) => res.status(404).json({ fallthrough: true }));
    const srv = app.listen(0);
    await new Promise<void>((r) => srv.once('listening', () => r()));
    const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    try {
      // An absent optional param is not a where mismatch.
      const absent = await fetch(`${base}/opt`);
      expect(absent.status).toBe(200);
      expect(await absent.json()).toEqual({ id: null });
      expect((await fetch(`${base}/opt/42`)).status).toBe(200);
      expect((await fetch(`${base}/opt/blue`)).status).toBe(404);
      // null / "" / true are not numbers, however Number() coerces them.
      for (const ids of [[null], [''], [true], ['x']]) {
        const res = await fetch(`${base}/nums`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids }) });
        expect(res.status, JSON.stringify(ids)).toBe(422);
      }
      const ok = await fetch(`${base}/nums`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: [1, '2'] }) });
      expect(ok.status).toBe(200);
      expect(await ok.json()).toEqual({ body: { ids: [1, 2] } });
      // A throwing safeParse schema is a 422, never a 500 or a silent pass.
      const boom = await fetch(`${base}/boom`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      expect(boom.status).toBe(422);
      // cache: a controller that falls through must not leave its public
      // Cache-Control on the theme/404 answer that follows.
      const fall = await fetch(`${base}/fall`);
      expect(fall.status).toBe(404);
      expect(fall.headers.get('cache-control') ?? '').not.toContain('public');
    } finally {
      srv.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
});
