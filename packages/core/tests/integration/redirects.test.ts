import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { getEnvConfig } from '../../src/server/config/env.js';

describe('B2: redirects manager (C21)', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const send = (method: string, path: string, body?: unknown, auth = true) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        ...(auth && cookie ? { Cookie: cookie } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-b2-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    await send(
      'POST',
      '/api/v1/setup/install',
      {
        siteTitle: 'Redirects',
        tagline: 't',
        adminUsername: 'admin',
        adminEmail: 'admin@example.com',
        adminPassword: 'SuperSecret123!',
        databaseType: 'sqlite',
        branding: { brandName: 'Mayo', primaryColor: '#2563eb' },
      },
      false
    );
    const login = await send('POST', '/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' }, false);
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  });

  afterAll(() => {
    server?.close();
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('serves 301 and 302 redirects (ignoring trailing slash) and counts hits', async () => {
    const r301 = await send('POST', '/api/v1/redirects', {
      fromPath: '/old-post',
      toUrl: '/post/new-post',
      statusCode: 301,
    });
    expect(r301.status).toBe(201);
    const id301 = ((await r301.json()) as { data: { id: string } }).data.id;

    const r302 = await send('POST', '/api/v1/redirects', {
      fromPath: '/promo/',
      toUrl: 'https://example.com/offer',
      statusCode: 302,
    });
    expect(r302.status).toBe(201);

    // Hit /old-post/ (trailing slash ignored) -> 301
    const res1 = await fetch(`${baseUrl}/old-post/`, { redirect: 'manual' });
    expect(res1.status).toBe(301);
    expect(res1.headers.get('location')).toBe('/post/new-post');

    // Hit /old-post again -> hits = 2
    await fetch(`${baseUrl}/old-post`, { redirect: 'manual' });

    // Hit /promo -> 302
    const res2 = await fetch(`${baseUrl}/promo`, { redirect: 'manual' });
    expect(res2.status).toBe(302);
    expect(res2.headers.get('location')).toBe('https://example.com/offer');

    // Hit counts are written in the background (the redirect doesn't wait), so poll briefly.
    await vi.waitFor(async () => {
      const listRes = (await (await send('GET', '/api/v1/redirects')).json()) as {
        data: { items: Array<{ id: string; hits: number }> };
      };
      expect(listRes.data.items.find((i) => i.id === id301)?.hits).toBe(2);
    }, { timeout: 3000, interval: 50 });
  });

  it('rejects redirect loops and unsafe toUrl protocols', async () => {
    // Self loop
    expect(
      (await send('POST', '/api/v1/redirects', { fromPath: '/self', toUrl: '/self', statusCode: 301 })).status
    ).toBe(400);

    // Multi-step loop: /a -> /b, then /b -> /a
    expect(
      (await send('POST', '/api/v1/redirects', { fromPath: '/a', toUrl: '/b', statusCode: 301 })).status
    ).toBe(201);
    expect(
      (await send('POST', '/api/v1/redirects', { fromPath: '/b', toUrl: '/a', statusCode: 301 })).status
    ).toBe(400);

    // Unsafe protocols
    expect(
      (await send('POST', '/api/v1/redirects', { fromPath: '/bad1', toUrl: 'javascript:alert(1)', statusCode: 301 })).status
    ).toBe(400);
    expect(
      (await send('POST', '/api/v1/redirects', { fromPath: '/bad2', toUrl: '//evil.com', statusCode: 301 })).status
    ).toBe(400);
  });
  it('rejects backslash and control-character targets that browsers treat as off-site', async () => {
    const create = (fromPath: string, toUrl: string) =>
      send('POST', '/api/v1/redirects', { fromPath, toUrl, statusCode: 302 });
    expect((await create('/bs1', '/\\evil.com')).status).toBe(400);
    expect((await create('/bs2', '/\\/evil.com')).status).toBe(400);
    expect((await create('/bs3', '/\t/evil.com')).status).toBe(400);
    expect((await create('/bs4', 'https://example.com/a\\b')).status).toBe(400);
    expect((await create('/ok-rel', '/fine/path?x=1#y')).status).toBe(201);
  });

  it('reserves app prefixes on segment boundaries and still serves /admin-old', async () => {
    const create = (fromPath: string) => send('POST', '/api/v1/redirects', { fromPath, toUrl: '/home', statusCode: 302 });
    for (const reserved of ['/admin', '/admin/posts', '/api/v1/x', '/setup', '/uploads/a.png', '/wp-json/wp/v2', '/_astro/x.js', '/theme-assets/a.css', '/__mayo/x', '/robots.txt', '/sitemap.xml', '/%61dmin/x']) {
      expect((await create(reserved)).status, reserved).toBe(400);
    }
    const okRes = await create('/admin-old');
    expect(okRes.status).toBe(201);
    const id = ((await okRes.json()) as { data: { id: string } }).data.id;
    expect((await send('PATCH', `/api/v1/redirects/${id}`, { fromPath: '/admin/x' })).status).toBe(400);

    const hit = await fetch(`${baseUrl}/admin-old`, { redirect: 'manual' });
    expect(hit.status).toBe(302);
    expect(hit.headers.get('location')).toBe('/home');
  });

  it('treats absolute URLs on the site host as local for loop detection', async () => {
    const site = getEnvConfig().SITE_URL.replace(/\/+$/, '');
    expect((await send('POST', '/api/v1/redirects', { fromPath: '/loop-x', toUrl: `${site}/loop-y`, statusCode: 301 })).status).toBe(201);
    expect((await send('POST', '/api/v1/redirects', { fromPath: '/loop-y', toUrl: '/loop-x', statusCode: 301 })).status).toBe(400);
    expect((await send('POST', '/api/v1/redirects', { fromPath: '/loop-z', toUrl: `${site}/loop-z/`, statusCode: 301 })).status).toBe(400);
  });

  it('matches non-ASCII source paths against the percent-encoded request path', async () => {
    expect((await send('POST', '/api/v1/redirects', { fromPath: '/café', toUrl: '/coffee', statusCode: 301 })).status).toBe(201);
    const res = await fetch(`${baseUrl}/caf%C3%A9`, { redirect: 'manual' });
    expect(res.status).toBe(301);
    expect(res.headers.get('location')).toBe('/coffee');
  });

  it('serves the updated target right after an edit and stops after delete', async () => {
    const created = await send('POST', '/api/v1/redirects', { fromPath: '/moving', toUrl: '/first', statusCode: 302 });
    const id = ((await created.json()) as { data: { id: string } }).data.id;
    expect((await fetch(`${baseUrl}/moving`, { redirect: 'manual' })).headers.get('location')).toBe('/first');
    expect((await send('PATCH', `/api/v1/redirects/${id}`, { toUrl: '/second' })).status).toBe(200);
    expect((await fetch(`${baseUrl}/moving`, { redirect: 'manual' })).headers.get('location')).toBe('/second');
    expect((await send('DELETE', `/api/v1/redirects/${id}`)).status).toBe(200);
    expect((await fetch(`${baseUrl}/moving`, { redirect: 'manual' })).status).not.toBe(302);
  });

  it('exports and imports CSV, with a dry run that writes nothing and a per-row error report', async () => {
    const csv = 'from,to,status\n/csv-a,/csv-b,301\n/csv-c,https://example.com/x,302\n/admin/nope,/y,301\n/csv-b,/csv-a,301\n';
    const dry = (await (await send('POST', '/api/v1/redirects/import', { csv, dryRun: true })).json()) as {
      data: { created: number; total: number; errors: Array<{ line: number; code: string }> };
    };
    expect(dry.data.total).toBe(4);
    expect(dry.data.created).toBe(2);
    expect(dry.data.errors.map((e) => e.code).sort()).toEqual(['REDIRECT_LOOP', 'RESERVED_FROM_PATH']);
    expect((await fetch(`${baseUrl}/csv-c`, { redirect: 'manual' })).status).not.toBe(302);

    const real = (await (await send('POST', '/api/v1/redirects/import', { csv, dryRun: false })).json()) as {
      data: { created: number; errors: Array<{ code: string }> };
    };
    expect(real.data.created).toBe(2);
    expect(real.data.errors.map((e) => e.code).sort()).toEqual(['REDIRECT_LOOP', 'RESERVED_FROM_PATH']);
    expect((await fetch(`${baseUrl}/csv-c`, { redirect: 'manual' })).status).toBe(302);

    const exported = await send('GET', '/api/v1/redirects/export.csv');
    expect(exported.headers.get('content-type')).toContain('text/csv');
    expect(await exported.text()).toContain('/csv-a,/csv-b,301,0');
  });

  it('adds a 301 when a published post changes its slug, and not when auto-redirects are off', async () => {
    const make = async (title: string) => {
      const r = await send('POST', '/api/v1/content/post', { title, slug: title, status: 'published', contentBlocks: [] });
      return ((await r.json()) as { data: { post: { id: string } } }).data.post.id;
    };
    const id = await make('slug-old');
    expect((await send('PATCH', `/api/v1/content/post/${id}`, { slug: 'slug-new' })).status).toBe(200);
    const list = (await (await send('GET', '/api/v1/redirects')).json()) as { data: { items: Array<{ fromPath: string; toUrl: string; statusCode: number }> } };
    expect(list.data.items.find((i) => i.fromPath === '/post/slug-old')).toMatchObject({ toUrl: '/post/slug-new', statusCode: 301 });
    const viaOld = await fetch(`${baseUrl}/post/slug-old`, { redirect: 'manual' });
    expect(viaOld.status).toBe(301);
    expect(viaOld.headers.get('location')).toBe('/post/slug-new');

    // A second rename moves the first redirect on: no chain.
    expect((await send('PATCH', `/api/v1/content/post/${id}`, { slug: 'slug-newer' })).status).toBe(200);
    const list2 = (await (await send('GET', '/api/v1/redirects')).json()) as { data: { items: Array<{ fromPath: string; toUrl: string }> } };
    expect(list2.data.items.find((i) => i.fromPath === '/post/slug-old')?.toUrl).toBe('/post/slug-newer');
    expect(list2.data.items.find((i) => i.fromPath === '/post/slug-new')?.toUrl).toBe('/post/slug-newer');
  });

  it('pages the redirect list and reports meta.pagination; the CSV export still carries every redirect', async () => {
    expect((await send('POST', '/api/v1/redirects', { fromPath: '/page-a', toUrl: '/a', statusCode: 301 })).status).toBe(201);
    expect((await send('POST', '/api/v1/redirects', { fromPath: '/page-b', toUrl: '/b', statusCode: 301 })).status).toBe(201);
    type Page = {
      data: { items: Array<{ id: string }> };
      meta: { pagination: { total: number; page: number; limit: number; totalPages: number } };
    };
    const first = (await (await send('GET', '/api/v1/redirects?limit=1&page=1')).json()) as Page;
    expect(first.data.items).toHaveLength(1);
    expect(first.meta.pagination).toMatchObject({ page: 1, limit: 1 });
    expect(first.meta.pagination.total).toBeGreaterThanOrEqual(2);
    expect(first.meta.pagination.totalPages).toBe(first.meta.pagination.total);
    const second = (await (await send('GET', '/api/v1/redirects?limit=1&page=2')).json()) as Page;
    expect(second.data.items).toHaveLength(1);
    expect(second.data.items[0]!.id).not.toBe(first.data.items[0]!.id);
    const csv = await (await send('GET', '/api/v1/redirects/export.csv')).text();
    // /a already redirects to /b, so the new rule is flattened to the final address.
    expect(csv).toContain('/page-a,/b,301,0');
    expect(csv).toContain('/page-b,/b,301,0');
  });

  it('serves 307 and 308 redirects keeping the method', async () => {
    expect((await send('POST', '/api/v1/redirects', { fromPath: '/temp-307', toUrl: '/there', statusCode: 307 })).status).toBe(201);
    expect((await send('POST', '/api/v1/redirects', { fromPath: '/perm-308', toUrl: '/there', statusCode: 308 })).status).toBe(201);
    const r307 = await fetch(`${baseUrl}/temp-307`, { redirect: 'manual' });
    expect(r307.status).toBe(307);
    expect(r307.headers.get('location')).toBe('/there');
    const r308 = await fetch(`${baseUrl}/perm-308`, { redirect: 'manual' });
    expect(r308.status).toBe(308);
    expect(r308.headers.get('location')).toBe('/there');
    // Other codes are still refused.
    expect((await send('POST', '/api/v1/redirects', { fromPath: '/code-303', toUrl: '/there', statusCode: 303 })).status).toBe(400);
  });

  it('answers 410 Gone with no target and noindex, and converts to and from 410', async () => {
    const created = await send('POST', '/api/v1/redirects', { fromPath: '/gone-page', statusCode: 410 });
    expect(created.status).toBe(201);
    const gone = ((await created.json()) as { data: { id: string; toUrl: string; statusCode: number } }).data;
    expect(gone).toMatchObject({ toUrl: '', statusCode: 410 });

    const res = await fetch(`${baseUrl}/gone-page`, { redirect: 'manual' });
    expect(res.status).toBe(410);
    expect(res.headers.get('location')).toBeNull();
    expect(res.headers.get('x-robots-tag')).toContain('noindex');

    // A 410 with a target is a mistake, not a redirect.
    expect((await send('POST', '/api/v1/redirects', { fromPath: '/gone-two', toUrl: '/there', statusCode: 410 })).status).toBe(400);
    // Pointing at a 410 address is fine (no loop through it).
    expect((await send('POST', '/api/v1/redirects', { fromPath: '/to-gone', toUrl: '/gone-page', statusCode: 301 })).status).toBe(201);

    // Back to a redirect needs a target; to 410 drops the old target.
    expect((await send('PATCH', `/api/v1/redirects/${gone.id}`, { statusCode: 301 })).status).toBe(400);
    expect((await send('PATCH', `/api/v1/redirects/${gone.id}`, { statusCode: 301, toUrl: '/back' })).status).toBe(200);
    expect((await fetch(`${baseUrl}/gone-page`, { redirect: 'manual' })).status).toBe(301);
    const toGone = await send('PATCH', `/api/v1/redirects/${gone.id}`, { statusCode: 410 });
    expect(((await toGone.json()) as { data: { toUrl: string } }).data.toUrl).toBe('');
    expect((await fetch(`${baseUrl}/gone-page`, { redirect: 'manual' })).status).toBe(410);
  });

  it('imports and exports 307, 308 and 410 rows in CSV', async () => {
    const csv = 'from,to,status\n/csv-307,/x,307\n/csv-308,/x,308\n/csv-gone,,410\n/csv-bad,/x,303\n';
    const real = (await (await send('POST', '/api/v1/redirects/import', { csv, dryRun: false })).json()) as {
      data: { created: number; errors: Array<{ code: string }> };
    };
    expect(real.data.created).toBe(3);
    expect(real.data.errors.map((e) => e.code)).toEqual(['INVALID_STATUS']);
    expect((await fetch(`${baseUrl}/csv-gone`, { redirect: 'manual' })).status).toBe(410);
    const exported = await (await send('GET', '/api/v1/redirects/export.csv')).text();
    expect(exported).toContain('/csv-307,/x,307,');
    expect(exported).toContain('/csv-gone,,410,');
  });

  it('caps source and target length in CSV rows too, not only in the form', async () => {
    const csv = `from,to,status\n/${'a'.repeat(301)},/x,301\n/long-target,/${'b'.repeat(1001)},301\n`;
    const dry = (await (await send('POST', '/api/v1/redirects/import', { csv, dryRun: true })).json()) as {
      data: { created: number; errors: Array<{ code: string }> };
    };
    expect(dry.data.created).toBe(0);
    expect(dry.data.errors).toHaveLength(2);
  });

  it('logs public 404s, lists the most hit first, and clears one when a redirect is made', async () => {
    expect((await fetch(`${baseUrl}/missing-page-xyz`)).status).toBe(404);
    expect((await fetch(`${baseUrl}/missing-page-xyz`)).status).toBe(404);
    expect((await fetch(`${baseUrl}/also-missing-xyz`)).status).toBe(404);
    // App addresses are not logged.
    await fetch(`${baseUrl}/api/v1/no-such-endpoint`);
    await fetch(`${baseUrl}/favicon.ico`);

    const list = async () =>
      ((await (await send('GET', '/api/v1/redirects/not-found')).json()) as {
        data: { items: Array<{ path: string; hits: number; lastSeenAt: string }> };
      }).data.items;
    await vi.waitFor(async () => {
      const items = await list();
      expect(items[0]).toMatchObject({ path: '/missing-page-xyz', hits: 2 });
      expect(items.some((i) => i.path === '/also-missing-xyz')).toBe(true);
      expect(items.some((i) => i.path.startsWith('/api'))).toBe(false);
      expect(items.some((i) => i.path === '/favicon.ico')).toBe(false);
    }, { timeout: 3000, interval: 50 });

    // Anonymous visitors cannot read the log.
    expect((await send('GET', '/api/v1/redirects/not-found', undefined, false)).status).toBeGreaterThanOrEqual(401);

    // Making the redirect clears its log line.
    expect((await send('POST', '/api/v1/redirects', { fromPath: '/missing-page-xyz', toUrl: '/home', statusCode: 301 })).status).toBe(201);
    expect((await list()).some((i) => i.path === '/missing-page-xyz')).toBe(false);

    // A line can also be dismissed.
    expect((await send('DELETE', '/api/v1/redirects/not-found?path=%2Falso-missing-xyz')).status).toBe(200);
    expect((await list()).some((i) => i.path === '/also-missing-xyz')).toBe(false);

    // A page published at a missing address takes it off the list; a draft does not.
    await fetch(`${baseUrl}/post/written-later`);
    await vi.waitFor(async () => expect((await list()).some((i) => i.path === '/post/written-later')).toBe(true), { timeout: 3000, interval: 50 });
    const made = (await (await send('POST', '/api/v1/content/post', { title: 'Later', slug: 'written-later', status: 'draft' })).json()) as { data: { post: { id: string } } };
    expect((await list()).some((i) => i.path === '/post/written-later')).toBe(true);
    expect((await send('PATCH', `/api/v1/content/post/${made.data.post.id}`, { status: 'published' })).status).toBe(200);
    expect((await list()).some((i) => i.path === '/post/written-later')).toBe(false);
  });

  it('serves regex redirects with captures, exact rules first (task 118)', async () => {
    const created = await send('POST', '/api/v1/redirects', {
      fromPath: '^/legacy/(\\d+)-([a-z-]+)$', toUrl: '/post/$2-$1', statusCode: 301, isRegex: true,
    });
    expect(created.status).toBe(201);
    const item = ((await created.json()) as { data: { id: string; isRegex: boolean } }).data;
    expect(item.isRegex).toBe(true);

    const hit = await fetch(`${baseUrl}/legacy/42-hello-world`, { redirect: 'manual' });
    expect(hit.status).toBe(301);
    expect(hit.headers.get('location')).toBe('/post/hello-world-42');

    // An exact rule for the same address wins over the pattern.
    expect((await send('POST', '/api/v1/redirects', { fromPath: '/legacy/42-hello-world', toUrl: '/special', statusCode: 302 })).status).toBe(201);
    const exact = await fetch(`${baseUrl}/legacy/42-hello-world`, { redirect: 'manual' });
    expect(exact.status).toBe(302);
    expect(exact.headers.get('location')).toBe('/special');

    // A capture cannot inject a query or choose the host.
    expect((await send('POST', '/api/v1/redirects', { fromPath: '^/go/(.*)$', toUrl: '/landing/$1', statusCode: 302, isRegex: true })).status).toBe(201);
    const injected = await fetch(`${baseUrl}/go/x%3Fadmin%3D1`, { redirect: 'manual' });
    expect(injected.headers.get('location')).toBe('/landing/x%3Fadmin%3D1');
  });

  it('refuses unsafe, reserved and looping regex redirects (task 118)', async () => {
    const create = (fromPath: string, toUrl: string) =>
      send('POST', '/api/v1/redirects', { fromPath, toUrl, statusCode: 301, isRegex: true });
    expect((await create('/old/(.*)', '/new/$1')).status).toBe(400); // not anchored
    expect((await create('^/admin/(.*)$', '/new/$1')).status).toBe(400); // reserved
    expect((await create('^/(a+)+$', '/new/$1')).status).toBe(400); // nested quantifier
    expect((await create('^/loop/(.*)$', '/loop/$1')).status).toBe(400); // target matches own pattern
    expect((await create('^/host/(.*)$', '/$1')).status).toBe(400); // capture could choose the host
    expect((await create('^/gone/(.*)$', '/new/$2')).status).toBe(400); // no such capture
  });

  it('answers 410 for a regex family and toggles a rule between exact and regex (task 118)', async () => {
    const created = await send('POST', '/api/v1/redirects', { fromPath: '^/retired/(.*)$', statusCode: 410, isRegex: true });
    expect(created.status).toBe(201);
    const id = ((await created.json()) as { data: { id: string } }).data.id;
    const gone = await fetch(`${baseUrl}/retired/anything`, { redirect: 'manual' });
    expect(gone.status).toBe(410);
    expect(gone.headers.get('x-robots-tag')).toContain('noindex');

    const exact = await send('PATCH', `/api/v1/redirects/${id}`, { fromPath: '/retired-one', toUrl: '/back', statusCode: 301, isRegex: false });
    expect(exact.status).toBe(200);
    expect((await fetch(`${baseUrl}/retired-one`, { redirect: 'manual' })).headers.get('location')).toBe('/back');
    expect((await fetch(`${baseUrl}/retired/anything`, { redirect: 'manual' })).status).not.toBe(410);
  });

  it('imports and exports regex rules in CSV (task 118)', async () => {
    const csv = 'from,to,status,regex\n^/csv-old/(.*)$,/csv-new/$1,301,true\n^/(a+)+$,/x,301,true\n';
    const dry = (await (await send('POST', '/api/v1/redirects/import', { csv, dryRun: true })).json()) as {
      data: { created: number; createdRegex: number; errors: Array<{ code: string }> };
    };
    expect(dry.data.created).toBe(1);
    expect(dry.data.createdRegex).toBe(1);
    expect(dry.data.errors.map((e) => e.code)).toEqual(['INVALID_REGEX_PATTERN']);
    expect((await fetch(`${baseUrl}/csv-old/page`, { redirect: 'manual' })).status).not.toBe(301);

    const real = (await (await send('POST', '/api/v1/redirects/import', { csv, dryRun: false })).json()) as {
      data: { created: number; createdRegex: number };
    };
    expect(real.data).toMatchObject({ created: 1, createdRegex: 1 });
    const hit = await fetch(`${baseUrl}/csv-old/page`, { redirect: 'manual' });
    expect(hit.status).toBe(301);
    expect(hit.headers.get('location')).toBe('/csv-new/page');

    const exported = await (await send('GET', '/api/v1/redirects/export.csv')).text();
    expect(exported).toContain('from,to,status,hits,regex');
    expect(exported).toContain('^/csv-old/(.*)$,/csv-new/$1,301,');
    expect(exported).toContain(',true');
  });
});
