import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';

// Scorecard API lines: every list has a limit and paging; a missing id answers 404 and a wrong
// filter 400 on every route family. This covers the config/picker lists and the filter/delete
// gaps found in the 2026-12-31 ops/scorecard batch; other families already had their own tests.
describe('list paging, missing-id 404 and wrong-filter 400', () => {
  let server: Server;
  let baseUrl: string;
  let siteDir: string;
  let owner: string;
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const api = async (path: string, method = 'GET', body?: unknown) => {
    const res = await fetch(`${baseUrl}/api/v1${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Cookie: owner, Origin: baseUrl },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json: { data?: Record<string, unknown> & { items?: Array<{ id: string }> }; error?: { code?: string }; meta?: { pagination: { total: number; page: number; limit: number; totalPages: number } } } = {};
    try { json = JSON.parse(text); } catch { /* csv etc. */ }
    return { status: res.status, text, json, link: res.headers.get('link') };
  };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-paging-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetLoginRateLimits();
    server = createServer(await createApp({ logger: pino({ level: 'silent' }) }));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ siteTitle: 'Paging', adminUsername: 'owner', adminEmail: 'owner@example.com', adminPassword: 'Password123!' }),
    });
    const res = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ email: 'owner@example.com', password: 'Password123!' }),
    });
    expect(res.status).toBe(200);
    owner = (res.headers.get('set-cookie') ?? '').split(';')[0]!;
    for (const name of ['Alpha', 'Beta', 'Gamma']) {
      expect((await api('/menus', 'POST', { name, location: 'none', items: [] })).status).toBe(201);
    }
  }, 60_000);

  afterAll(async () => {
    await new Promise((r) => server.close(r));
    closeDatabase();
    resetLoginRateLimits();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR; else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('pages config/picker lists with meta.pagination and a Link header, default limit 500', async () => {
    const page1 = await api('/menus?limit=2&page=1');
    expect(page1.status).toBe(200);
    expect(page1.json.data.items).toHaveLength(2);
    expect(page1.json.meta.pagination).toMatchObject({ page: 1, limit: 2, totalPages: 2 });
    expect(page1.json.meta.pagination.total).toBeGreaterThanOrEqual(3);
    expect(page1.link).toContain('rel="next"');
    const page2 = await api('/menus?limit=2&page=2');
    expect(page2.json.data.items.length).toBe(page1.json.meta.pagination.total - 2);
    const ids = new Set([...(page1.json.data?.items ?? []), ...(page2.json.data?.items ?? [])].map((m) => m.id));
    expect(ids.size).toBe(page1.json.meta.pagination.total);

    for (const path of [
      '/taxonomies', '/media/folders', '/plugins', '/plugins/blocks', '/plugins/notices',
      '/themes', '/schema/post-types', '/users/roles', '/ai/tools',
      '/tools/backups', '/redirects/not-found', '/tools/jobs', '/settings/history',
    ]) {
      const res = await api(path);
      expect(res.status, `${path}: ${res.text.slice(0, 200)}`).toBe(200);
      expect(res.json.meta.pagination, path).toMatchObject({ page: 1 });
      expect(typeof res.json.meta.pagination.total, path).toBe('number');
    }
    // Roles keep their extra field next to the paged items.
    const roles = await api('/users/roles?limit=2');
    expect(roles.json.data.items).toHaveLength(2);
    expect(Array.isArray(roles.json.data.availablePermissions)).toBe(true);
    expect(roles.json.meta.pagination.total).toBeGreaterThanOrEqual(6);
    // Own-account lists keep the bare-array data shape, with pagination in meta.
    for (const path of ['/auth/sessions', '/auth/app-passwords', '/auth/passkeys']) {
      const res = await api(path);
      expect(res.status, path).toBe(200);
      expect(Array.isArray(res.json.data), path).toBe(true);
      expect(res.json.meta.pagination, path).toMatchObject({ page: 1, limit: 500 });
    }
    // limit is capped at 500, not an error.
    const capped = await api('/menus?limit=9999');
    expect(capped.json.meta.pagination.limit).toBe(500);
  });

  it('answers 400 for a page/limit that is not a positive whole number', async () => {
    for (const path of ['/menus?page=0', '/menus?limit=abc', '/themes?limit=-1', '/tools/jobs?page=1.5', '/auth/sessions?limit=0', '/settings/history?page=x']) {
      const res = await api(path);
      expect(res.status, path).toBe(400);
      expect(res.json.error.code, path).toBe('VALIDATION_ERROR');
    }
  });

  it('answers 400 for wrong filters instead of silently listing something else', async () => {
    for (const path of [
      '/users?status=bogus',
      '/audit/export?format=xml',
      '/search?limit=abc',
      '/search?limit=0',
    ]) {
      const res = await api(path);
      expect(res.status, `${path}: ${res.text.slice(0, 160)}`).toBe(400);
    }
    // The audit list's established contract for a junk query is 422 with
    // details (same as unknown sort/fields), not a silent clamp.
    for (const path of ['/audit?order=sideways', '/audit?from=not-a-date', '/audit?afterSeq=-1', '/audit?limit=0']) {
      const res = await api(path);
      expect(res.status, `${path}: ${res.text.slice(0, 160)}`).toBe(422);
      expect(res.json.error.code, path).toBe('VALIDATION_ERROR');
    }
    // The valid spellings still work.
    expect((await api('/users?status=active')).status).toBe(200);
    expect((await api('/audit?order=newest&limit=5')).status).toBe(200);
    expect((await api('/search?q=hello&limit=5')).status).toBe(200);
    const suspended = await api('/users?status=suspended');
    expect(suspended.json.data.items).toEqual([]);
  });

  it('answers 404 when deleting an id that does not exist', async () => {
    for (const [path, code] of [
      ['/menus/no-such-menu', 'MENU_NOT_FOUND'],
      ['/auth/app-passwords/no-such-id', 'APP_PASSWORD_NOT_FOUND'],
      ['/auth/passkeys/no-such-id', 'PASSKEY_NOT_FOUND'],
      ['/redirects/no-such-id', 'REDIRECT_NOT_FOUND'],
      ['/media/folders/no-such-id', 'FOLDER_NOT_FOUND'],
      ['/comments/no-such-id', 'COMMENT_NOT_FOUND'],
      ['/webhooks/no-such-id', 'WEBHOOK_NOT_FOUND'],
    ] as const) {
      const res = await api(path, 'DELETE');
      expect(res.status, `${path}: ${res.text.slice(0, 160)}`).toBe(404);
      expect(res.json.error.code, path).toBe(code);
    }
    const wp = await fetch(`${baseUrl}/wp-json/wp/v2/users/me/application-passwords/no-such-id`, {
      method: 'DELETE',
      headers: { Cookie: owner, Origin: baseUrl },
    });
    expect(wp.status).toBe(404);
    await wp.text();
  });
});
